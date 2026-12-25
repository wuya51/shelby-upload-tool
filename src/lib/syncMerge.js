// Pure snapshot helpers shared by the browser sync layer and unit tests.
// A snapshot is the portable picture of a user's saved connections and capsule link keys.

export const SYNC_APP = 'shelby-capsule';
export const SYNC_VERSION = 1;

export function emptySnapshot() {
  return { app: SYNC_APP, version: SYNC_VERSION, updatedAt: '', connections: [], vault: {} };
}

/** Stable identity of a saved connection: one access key, one bucket, one endpoint. */
export function connectionFingerprint(conn = {}) {
  return [conn.endpoint, conn.region, conn.bucket, conn.accessKeyId]
    .map((v) => String(v || '').trim().toLowerCase())
    .join('|');
}

const text = (v) => (v == null ? '' : String(v).trim());
const laterStamps = (a, b) => (text(a) >= text(b) ? text(a) : text(b));

function sanitizeConnection(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const conn = {
    endpoint: text(raw.endpoint),
    region: text(raw.region) || 'default',
    bucket: text(raw.bucket),
    accessKeyId: text(raw.accessKeyId),
    secretAccessKey: text(raw.secretAccessKey),
    savedAt: text(raw.savedAt),
  };
  if (!conn.endpoint || !/^https?:\/\//i.test(conn.endpoint)) return null;
  if (!conn.bucket || !conn.accessKeyId || !conn.secretAccessKey) return null;
  return conn;
}

function sanitizeVaultEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mode = text(raw.mode) || 'key';
  const keyB64 = text(raw.keyB64);
  if (mode === 'key' && !keyB64) return null;
  const size = Number(raw.size);
  return {
    mode,
    keyB64,
    name: text(raw.name),
    size: Number.isFinite(size) && size > 0 ? size : 0,
    savedAt: text(raw.savedAt),
  };
}

export function normalizeSnapshot(raw) {
  const out = emptySnapshot();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  out.updatedAt = text(raw.updatedAt);

  const connections = [];
  const seen = new Set();
  for (const item of Array.isArray(raw.connections) ? raw.connections : []) {
    const conn = sanitizeConnection(item);
    if (!conn) continue;
    const fp = connectionFingerprint(conn);
    if (seen.has(fp)) continue;
    seen.add(fp);
    connections.push(conn);
  }
  out.connections = connections;

  if (raw.vault && typeof raw.vault === 'object' && !Array.isArray(raw.vault)) {
    for (const [objectKey, value] of Object.entries(raw.vault)) {
      const entry = sanitizeVaultEntry(value);
      if (objectKey && entry) out.vault[objectKey] = entry;
    }
  }
  return out;
}

/**
 * Union of two snapshots. Duplicate connections keep the newer savedAt; duplicate
 * vault entries keep the newer savedAt. Neither input is mutated.
 */
export function mergeSnapshots(localRaw, remoteRaw) {
  const a = normalizeSnapshot(localRaw);
  const b = normalizeSnapshot(remoteRaw);

  const conns = new Map();
  for (const conn of [...a.connections, ...b.connections]) {
    const fp = connectionFingerprint(conn);
    const prev = conns.get(fp);
    if (!prev || text(conn.savedAt) >= text(prev.savedAt)) conns.set(fp, conn);
  }
  const connections = [...conns.values()].sort((x, y) => text(y.savedAt).localeCompare(text(x.savedAt)));

  const vault = { ...a.vault };
  for (const [objectKey, entry] of Object.entries(b.vault)) {
    const prev = vault[objectKey];
    if (!prev || text(entry.savedAt) >= text(prev.savedAt)) vault[objectKey] = entry;
  }

  return {
    app: SYNC_APP,
    version: SYNC_VERSION,
    updatedAt: laterStamps(a.updatedAt, b.updatedAt),
    connections,
    vault,
  };
}
