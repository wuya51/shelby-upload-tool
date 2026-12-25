// Optional Google sign-in + Drive app-folder sync. Runs entirely in the browser:
// Google Identity Services issues a short-lived token, and the sync file lives in
// the signed-in user's hidden Drive appDataFolder. Nothing passes through us.
import { clearGoogleSession, getGoogleSession, saveGoogleSession } from './storage.js';

const CLIENT_KEY = 'shelby-capsule:google-client-id';
// Public OAuth web Client ID for this deployment's origin (a Client ID is not a
// secret). `VITE_GOOGLE_CLIENT_ID` overrides it for forks on other domains.
const BUILT_IN_CLIENT_ID = '4830962674-gsnn96aen6afna22uk4qouh5jm1jrt61.apps.googleusercontent.com';
export const SYNC_FILE_NAME = 'shelby-capsule-sync.json';
const SCOPES = 'openid email profile https://www.googleapis.com/auth/drive.appdata';
const GIS_SRC = 'https://accounts.google.com/gsi/client';
const DRIVE_FILES = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

export class GoogleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GoogleError';
    this.code = code;
  }
}

/** Deployment-wide Client ID: build-time env var wins, else the built-in public one. */
export function getDeploymentGoogleClientId() {
  try {
    return String(import.meta.env?.VITE_GOOGLE_CLIENT_ID || '').trim() || BUILT_IN_CLIENT_ID;
  } catch {
    return BUILT_IN_CLIENT_ID;
  }
}

/** Deployment Client ID wins; otherwise a Client ID saved in this browser. */
export function getGoogleClientId() {
  const fromDeployment = getDeploymentGoogleClientId();
  if (fromDeployment) return fromDeployment;
  try {
    return String(localStorage.getItem(CLIENT_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setGoogleClientId(id) {
  const clean = String(id || '').trim();
  try {
    if (clean) localStorage.setItem(CLIENT_KEY, clean);
    else localStorage.removeItem(CLIENT_KEY);
  } catch {
    /* storage blocked */
  }
  return clean;
}

let gisPromise = null;

function loadGoogleIdentity() {
  if (globalThis.google?.accounts?.oauth2) return Promise.resolve(globalThis.google.accounts.oauth2);
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = GIS_SRC;
      script.async = true;
      script.defer = true;
      script.onload = () => {
        if (globalThis.google?.accounts?.oauth2) resolve(globalThis.google.accounts.oauth2);
        else {
          gisPromise = null;
          reject(new GoogleError('UNAVAILABLE', 'Google sign-in could not be initialised.'));
        }
      };
      script.onerror = () => {
        gisPromise = null;
        reject(new GoogleError('UNAVAILABLE', 'Could not load Google sign-in. Check your connection or content blocker.'));
      };
      document.head.appendChild(script);
    });
  }
  return gisPromise;
}

async function fetchProfile(accessToken) {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new GoogleError('PROFILE', `Google returned ${res.status} reading your profile.`);
  const data = await res.json();
  return { email: data.email || '', name: data.name || '', picture: data.picture || '' };
}

export async function signInWithGoogle() {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new GoogleError('NOT_CONFIGURED', 'Google sign-in is not configured for this deployment.');
  }
  const oauth2 = await loadGoogleIdentity();

  const token = await new Promise((resolve, reject) => {
    let client;
    try {
      client = oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPES,
        callback: (resp) => {
          if (resp && !resp.error && resp.access_token) resolve(resp);
          else {
            reject(
              new GoogleError(
                resp?.error === 'access_denied' ? 'DENIED' : 'AUTH',
                resp?.error_description || resp?.error || 'Google sign-in failed.',
              ),
            );
          }
        },
        error_callback: (err) => {
          const type = err?.type || '';
          if (type === 'popup_closed') reject(new GoogleError('CANCELLED', 'Google sign-in was cancelled.'));
          else if (type === 'popup_failed_to_open') {
            reject(new GoogleError('POPUP', 'Your browser blocked the Google sign-in popup. Allow popups and try again.'));
          } else reject(new GoogleError('AUTH', err?.message || 'Google sign-in failed.'));
        },
      });
    } catch (err) {
      reject(new GoogleError('AUTH', err?.message || 'Google sign-in could not start.'));
      return;
    }
    client.requestAccessToken({ prompt: '' });
  });

  const expiresAt = Date.now() + Math.max(60, (Number(token.expires_in) || 3600) - 30) * 1000;
  let profile = { email: '', name: '', picture: '' };
  try {
    profile = await fetchProfile(token.access_token);
  } catch {
    /* profile is decorative; keep the session usable */
  }
  const session = { accessToken: token.access_token, expiresAt, profile };
  saveGoogleSession(session);
  return session;
}

export async function signOutGoogle() {
  const session = getGoogleSession();
  clearGoogleSession();
  const token = session?.accessToken;
  if (!token) return;
  try {
    const oauth2 = await loadGoogleIdentity();
    await new Promise((resolve) => {
      const done = () => resolve();
      const timer = setTimeout(done, 2500);
      try {
        oauth2.revoke(token, () => {
          clearTimeout(timer);
          done();
        });
      } catch {
        clearTimeout(timer);
        done();
      }
    });
  } catch {
    /* best-effort revoke */
  }
}

/* --------------------------------- Drive ---------------------------------- */

function authHeaders(token) {
  return { Authorization: `Bearer ${token}` };
}

async function driveError(res, action) {
  if (res.status === 401) {
    return new GoogleError('EXPIRED', 'Your Google session expired. Sign in again to resume Drive sync.');
  }
  if (res.status === 403) {
    return new GoogleError('DRIVE_PERMISSION', `Google Drive refused ${action} (403). Re-authorise Google sign-in and try again.`);
  }
  return new GoogleError('DRIVE', `Google Drive returned ${res.status} while ${action}.`);
}

/** Returns the Drive file id of the sync file, or null if it does not exist yet. */
export async function googleDriveFind(session) {
  const token = session?.accessToken;
  if (!token) throw new GoogleError('NO_SESSION', 'Not signed in with Google.');
  const q = encodeURIComponent(`name='${SYNC_FILE_NAME}' and trashed=false`);
  const fields = encodeURIComponent('files(id,name,modifiedTime)');
  const res = await fetch(`${DRIVE_FILES}?spaces=appDataFolder&q=${q}&fields=${fields}&pageSize=1`, {
    headers: authHeaders(token),
  });
  if (!res.ok) throw await driveError(res, 'finding your sync file');
  const data = await res.json();
  return data.files?.[0]?.id || null;
}

/** Reads the sync file. Returns { fileId, data } where data is null if missing. */
export async function googleDriveRead(session) {
  const token = session?.accessToken;
  if (!token) throw new GoogleError('NO_SESSION', 'Not signed in with Google.');
  const fileId = await googleDriveFind(session);
  if (!fileId) return { fileId: null, data: null };
  const res = await fetch(`${DRIVE_FILES}/${encodeURIComponent(fileId)}?alt=media`, {
    headers: authHeaders(token),
  });
  if (res.status === 404) return { fileId: null, data: null };
  if (!res.ok) throw await driveError(res, 'reading your sync file');
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { fileId, data };
}

/** Creates or overwrites the sync file with a snapshot. Returns the file id. */
export async function googleDriveWrite(session, snapshot, fileId) {
  const token = session?.accessToken;
  if (!token) throw new GoogleError('NO_SESSION', 'Not signed in with Google.');
  const json = JSON.stringify(snapshot);

  if (fileId) {
    const res = await fetch(`${DRIVE_UPLOAD}/${encodeURIComponent(fileId)}?uploadType=media`, {
      method: 'PATCH',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      body: json,
    });
    if (!res.ok) throw await driveError(res, 'saving your sync file');
    return fileId;
  }

  const boundary = `shelby-capsule-${Math.random().toString(36).slice(2, 12)}`;
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify({ name: SYNC_FILE_NAME, parents: ['appDataFolder'] }),
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    json,
    `--${boundary}--`,
    '',
  ].join('\r\n');
  const res = await fetch(`${DRIVE_UPLOAD}?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { ...authHeaders(token), 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!res.ok) throw await driveError(res, 'creating your sync file');
  const out = await res.json();
  return out.id || null;
}

/** Permanently deletes the sync file from the app folder. Returns false if none existed. */
export async function googleDriveDelete(session) {
  const token = session?.accessToken;
  if (!token) throw new GoogleError('NO_SESSION', 'Not signed in with Google.');
  const fileId = await googleDriveFind(session);
  if (!fileId) return false;
  const res = await fetch(`${DRIVE_FILES}/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
  if (res.status === 404) return false;
  if (!res.ok) throw await driveError(res, 'removing your Drive backup');
  return true;
}
