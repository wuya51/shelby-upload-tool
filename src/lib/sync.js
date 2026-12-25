// Coordinates the Google Drive backup. Sign-in pulls + merges; local edits overwrite
// the file with the current snapshot so removals stick. Device-local data stays the
// source of truth between syncs.
import { GoogleError, googleDriveFind, googleDriveRead, googleDriveWrite } from './google.js';
import {
  applySyncSnapshot,
  clearGoogleSession,
  getGoogleSession,
  getSyncSnapshot,
  isSyncEnabled,
  subscribeStorage,
} from './storage.js';
import { emptySnapshot, mergeSnapshots, normalizeSnapshot } from './syncMerge.js';

let timer = null;
let inflight = null;
let dirty = false;
let initialized = false;
const listeners = new Set();
let status = { state: 'idle', at: '', error: '' };

/** True only when the user opted in to Drive backup and holds a live session. */
function syncActive() {
  return isSyncEnabled() && !!getGoogleSession()?.accessToken;
}

export function subscribeSync(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getSyncStatus() {
  return status;
}

function setStatus(state, error = '') {
  status = { state, at: new Date().toISOString(), error };
  for (const fn of listeners) {
    try {
      fn(status);
    } catch {
      /* ignore */
    }
  }
}

function handleFailure(err) {
  if (err instanceof GoogleError && err.code === 'EXPIRED') clearGoogleSession();
  setStatus('error', err?.message || 'Google Drive sync failed.');
}

/** Same connections + vault as the remote file? Then there is nothing to upload. */
function sameContent(a, b) {
  const key = (raw) => {
    const n = normalizeSnapshot(raw);
    return JSON.stringify({ connections: n.connections, vault: n.vault });
  };
  return key(a) === key(b);
}

/** Read Drive, union it with local data, write the union back, then fold it into local. */
export async function pullAndMerge() {
  const session = getGoogleSession();
  if (!session?.accessToken) return null;
  if (inflight) {
    dirty = true;
    return inflight;
  }
  const run = (async () => {
    setStatus('syncing');
    try {
      const { fileId, data } = await googleDriveRead(session);
      const merged = mergeSnapshots(getSyncSnapshot(), data || emptySnapshot());
      if (data && sameContent(merged, data)) {
        applySyncSnapshot(merged);
        setStatus('synced');
        return merged;
      }
      merged.updatedAt = new Date().toISOString();
      await googleDriveWrite(session, merged, fileId);
      applySyncSnapshot(merged);
      setStatus('synced');
      return merged;
    } catch (err) {
      handleFailure(err);
      throw err;
    }
  })();
  inflight = run;
  try {
    return await run;
  } finally {
    if (inflight === run) inflight = null;
    if (dirty) {
      dirty = false;
      scheduleSync(0);
    }
  }
}

/** Overwrite the Drive sync file with the current local snapshot. */
export async function pushLocalSnapshot() {
  if (!syncActive()) return null;
  const session = getGoogleSession();
  if (inflight) {
    dirty = true;
    return null;
  }
  const run = (async () => {
    setStatus('syncing');
    try {
      const fileId = await googleDriveFind(session);
      const snapshot = getSyncSnapshot();
      snapshot.updatedAt = new Date().toISOString();
      await googleDriveWrite(session, snapshot, fileId);
      setStatus('synced');
      return snapshot;
    } catch (err) {
      handleFailure(err);
      throw err;
    }
  })();
  inflight = run;
  try {
    return await run;
  } finally {
    if (inflight === run) inflight = null;
    if (dirty) {
      dirty = false;
      scheduleSync(0);
    }
  }
}

export function scheduleSync(delay = 900) {
  if (!syncActive()) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    pushLocalSnapshot().catch(() => {});
  }, delay);
}

/** Pause pending pushes (backup switched off or signed out). Remote file is left alone. */
export function stopSync() {
  clearTimeout(timer);
  timer = null;
  dirty = false;
  setStatus('idle');
}

/** Wire local storage changes to the Drive backup once per page load. */
export function initSync() {
  if (initialized) return;
  initialized = true;
  subscribeStorage((kind) => {
    if (kind === 'connection' || kind === 'vault') scheduleSync();
  });
}
