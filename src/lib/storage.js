// Browser-only persistence: active connection, saved connections, capsule key vault,
// optional Google session, and the sync-snapshot bridge. No credentials ever touch a server we run.
import { SYNC_APP, SYNC_VERSION, connectionFingerprint, mergeSnapshots } from './syncMerge.js';

const CONN_KEY = 'shelby-capsule:connection';
const CONNS_KEY = 'shelby-capsule:connections';
const VAULT_KEY = 'shelby-capsule:keyvault';
const GOOGLE_SESSION_KEY = 'shelby-capsule:google-session';
const SYNC_ENABLED_KEY = 'shelby-capsule:sync-enabled';

function readJson(store, key) {
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(store, key, value) {
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------ change events ----------------------------- */

const listeners = new Set();
let muted = 0;

export function subscribeStorage(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(kind) {
  if (muted > 0) return;
  for (const fn of listeners) {
    try {
      fn(kind);
    } catch {
      /* a broken listener must not break saving */
    }
  }
}

/* ------------------------------- connection ------------------------------- */

export function loadConnection() {
  let fromSession = null;
  let fromLocal = null;
  try {
    fromSession = readJson(sessionStorage, CONN_KEY);
    fromLocal = readJson(localStorage, CONN_KEY);
  } catch {
    /* storage blocked */
  }
  if (fromSession) return fromSession;
  if (fromLocal) {
    // Migrate installs from before saved connections existed.
    if (getRememberedConnections().length === 0) upsertRemembered(fromLocal);
    return fromLocal;
  }
  return null;
}

export function saveConnection(conn, remember) {
  const payload = JSON.stringify(conn);
  const store = remember ? localStorage : sessionStorage;
  const other = remember ? sessionStorage : localStorage;
  try {
    store.setItem(CONN_KEY, payload);
    other.removeItem(CONN_KEY);
  } catch {
    /* storage blocked: keep in memory only */
  }
  if (remember) upsertRemembered(conn);
  emit('connection');
}

/** Closes the active session. Saved (remembered) connections stay until forgotten. */
export function clearConnection() {
  try {
    sessionStorage.removeItem(CONN_KEY);
    localStorage.removeItem(CONN_KEY);
  } catch {
    /* ignore */
  }
}

function getRememberedRaw() {
  const list = readJson(localStorage, CONNS_KEY);
  return Array.isArray(list) ? list.filter((c) => c && typeof c === 'object') : [];
}

function writeRemembered(list) {
  writeJson(localStorage, CONNS_KEY, list);
}

export function getRememberedConnections() {
  const seen = new Set();
  const out = [];
  for (const item of getRememberedRaw()) {
    if (!item.bucket || !item.accessKeyId || !item.secretAccessKey) continue;
    const fp = connectionFingerprint(item);
    if (seen.has(fp)) continue;
    seen.add(fp);
    out.push(item);
  }
  return out.sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
}

function upsertRemembered(conn) {
  const entry = {
    endpoint: conn.endpoint,
    region: conn.region,
    bucket: conn.bucket,
    accessKeyId: conn.accessKeyId,
    secretAccessKey: conn.secretAccessKey,
    savedAt: new Date().toISOString(),
  };
  const fp = connectionFingerprint(entry);
  const list = getRememberedRaw().filter((c) => connectionFingerprint(c) !== fp);
  list.unshift(entry);
  writeRemembered(list);
}

export function forgetRememberedConnection(fingerprint) {
  const before = getRememberedRaw();
  const after = before.filter((c) => connectionFingerprint(c) !== fingerprint);
  if (after.length === before.length) return false;
  writeRemembered(after);
  emit('connection');
  return true;
}

/* --------------------------------- vault --------------------------------- */

/**
 * Key vault: remembers the link key for capsules created on this device so the
 * owner can reopen / re-share them from the vault later. Never stores passphrases.
 */
export function getVault() {
  const v = readJson(localStorage, VAULT_KEY);
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

export function putVaultItem(objectKey, item) {
  try {
    const vault = getVault();
    vault[objectKey] = { ...item, savedAt: new Date().toISOString() };
    localStorage.setItem(VAULT_KEY, JSON.stringify(vault));
  } catch {
    /* storage blocked */
  }
  emit('vault');
}

export function deleteVaultItem(objectKey) {
  const vault = getVault();
  if (!(objectKey in vault)) return false;
  delete vault[objectKey];
  writeJson(localStorage, VAULT_KEY, vault);
  emit('vault');
  return true;
}

/* ------------------------------ Google session ---------------------------- */

export function getGoogleSession() {
  const session = readJson(sessionStorage, GOOGLE_SESSION_KEY);
  if (!session || !session.accessToken) return null;
  if (session.expiresAt && Date.now() >= session.expiresAt) {
    try {
      sessionStorage.removeItem(GOOGLE_SESSION_KEY);
    } catch {
      /* ignore */
    }
    return null;
  }
  return session;
}

export function saveGoogleSession(session) {
  writeJson(sessionStorage, GOOGLE_SESSION_KEY, session);
  emit('google');
}

export function clearGoogleSession() {
  try {
    sessionStorage.removeItem(GOOGLE_SESSION_KEY);
  } catch {
    /* ignore */
  }
  emit('google');
}

/* ------------------------------ sync opt-in ------------------------------- */

/** Drive backup is opt-in: nothing leaves the browser until the user turns it on. */
export function isSyncEnabled() {
  try {
    return localStorage.getItem(SYNC_ENABLED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSyncEnabled(on) {
  try {
    if (on) localStorage.setItem(SYNC_ENABLED_KEY, '1');
    else localStorage.removeItem(SYNC_ENABLED_KEY);
  } catch {
    /* storage blocked */
  }
  emit('sync');
}

/* ------------------------------ sync bridge ------------------------------- */

/** Snapshot of what should be backed up to Google Drive. */
export function getSyncSnapshot() {
  return {
    app: SYNC_APP,
    version: SYNC_VERSION,
    updatedAt: new Date().toISOString(),
    connections: getRememberedConnections(),
    vault: getVault(),
  };
}

/** Fold a snapshot from Drive into local storage without re-triggering a push. */
export function applySyncSnapshot(snapshot) {
  muted += 1;
  try {
    const merged = mergeSnapshots(getSyncSnapshot(), snapshot);
    writeRemembered(merged.connections);
    writeJson(localStorage, VAULT_KEY, merged.vault);
  } finally {
    muted -= 1;
  }
  // Views open while a pull lands (connect screen, vault) need to re-read storage.
  emit('sync');
}
