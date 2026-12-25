// Shelby Capsule container (.sbcap)
//
// Layout
//   [0..6)   magic "SBCAP1"
//   [6]      flags (bit0 = encrypted)
//   [7]      mode (0 = open, 1 = link key, 2 = passphrase)
//   [8..24)  salt (16 bytes, passphrase mode)
//   [24..32) nonce prefix (8 bytes, encrypted modes)
//   [32..36) PBKDF2 iterations (u32 BE, passphrase mode)
//   [36..40) reserved
//
// Plain capsule body: [u32 manifestLen][manifest JSON][file bytes...]
// Encrypted body:     AES-256-GCM over the same inner layout, split into
//                     4 MiB chunks; nonce = prefix(8) || chunkIndex(4),
//                     AAD = "SBCAP1:<chunkIndex>".
import { sha256Blob } from './sha256.js';

const MAGIC = 'SBCAP1';
const HEADER_LEN = 40;
const CHUNK_SIZE = 4 * 1024 * 1024;
const FLAG_ENCRYPTED = 1;
export const MODE_NONE = 0;
export const MODE_KEY = 1;
export const MODE_PASSPHRASE = 2;
export const KDF_ITERATIONS = 600000;
export const FREE_TIER_BYTES = 10 * 1024 ** 3;
export const BILLING_UNIT = 10 * 1024 * 1024;
const CAPSULE_EXT = '.sbcap';
export const CAPSULE_CONTENT_TYPE = 'application/vnd.shelby.capsule';

class CapsuleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CapsuleError';
    this.code = code;
  }
}

const te = new TextEncoder();
const td = new TextDecoder();

const utf8 = (s) => te.encode(s);

function u32(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, false);
  return b;
}

function readU32(bytes, off) {
  return new DataView(bytes.buffer, bytes.byteOffset + off, 4).getUint32(0, false);
}

function randomBytes(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function generateLinkKey() {
  return toBase64Url(randomBytes(32));
}

/** Normalise a capsule-internal path (POSIX-ish, no traversal, no leading slash). */
export function normalizePath(input) {
  const parts = String(input || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p && p !== '.' && p !== '..');
  return parts.join('/') || 'file';
}

export function basename(path) {
  const p = normalizePath(path);
  return p.slice(p.lastIndexOf('/') + 1);
}

export function slugify(name) {
  const s = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || 'capsule';
}

const MIME_BY_EXT = {
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', html: 'text/html', css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript', jsx: 'text/javascript', ts: 'text/plain', tsx: 'text/plain',
  json: 'application/json', xml: 'application/xml', yaml: 'text/yaml', yml: 'text/yaml',
  pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip', tar: 'application/x-tar',
  '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', avif: 'image/avif', ico: 'image/x-icon',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', m4a: 'audio/mp4',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  wasm: 'application/wasm', parquet: 'application/vnd.apache.parquet', safetensors: 'application/octet-stream',
  gguf: 'application/octet-stream', bin: 'application/octet-stream', exe: 'application/octet-stream',
};

function guessMime(path) {
  const base = basename(path).toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  return MIME_BY_EXT[base.slice(dot + 1)] || 'application/octet-stream';
}

export function isCapsuleKey(key) {
  return String(key || '').toLowerCase().endsWith(CAPSULE_EXT);
}

/* ------------------------------- billing -------------------------------- */

/** Shelby meters objects and multipart parts at a 10 MiB minimum. */
export function billedBytes(size) {
  return size <= 0 ? 0 : Math.ceil(size / BILLING_UNIT) * BILLING_UNIT;
}

function estimateManifestBytes(fileCount) {
  return 260 + fileCount * 230;
}

/** Rough capsule size before it is built (manifest hashes are fixed-width hex). */
export function estimateCapsuleSize(rawBytes, fileCount, encrypted) {
  const manifest = estimateManifestBytes(fileCount);
  const inner = 4 + manifest + rawBytes;
  if (!encrypted) return 40 + inner;
  return 40 + inner + Math.ceil(inner / CHUNK_SIZE) * 16;
}

export function billingSummary(fileSizes, capsuleSize) {
  const rawBytes = fileSizes.reduce((a, s) => a + s, 0);
  const looseBilled = fileSizes.reduce((a, s) => a + billedBytes(s), 0);
  const capsuleBilled = billedBytes(capsuleSize);
  const saved = looseBilled - capsuleBilled;
  return {
    count: fileSizes.length,
    rawBytes,
    looseBilled,
    capsuleBilled,
    saved,
    shareLoose: looseBilled / FREE_TIER_BYTES,
    shareCapsule: capsuleBilled / FREE_TIER_BYTES,
  };
}

/* ------------------------------- crypto --------------------------------- */

async function derivePassphraseKey(passphrase, salt, iterations) {
  const baseKey = await crypto.subtle.importKey('raw', utf8(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function importRawKey(keyBytes) {
  if (!keyBytes || keyBytes.length !== 32) throw new CapsuleError('BAD_KEY', 'A capsule key must be 32 bytes.');
  return crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function nonceFor(prefix, index) {
  const n = new Uint8Array(12);
  n.set(prefix, 0);
  new DataView(n.buffer).setUint32(8, index, false);
  return n;
}

const aadFor = (index) => utf8(`SBCAP1:${index}`);

function buildHeader({ encrypted, mode, salt, prefix, iterations }) {
  const h = new Uint8Array(HEADER_LEN);
  h.set(utf8(MAGIC), 0);
  h[6] = encrypted ? FLAG_ENCRYPTED : 0;
  h[7] = mode;
  h.set(salt || new Uint8Array(16), 8);
  h.set(prefix || new Uint8Array(8), 24);
  new DataView(h.buffer).setUint32(32, iterations || 0, false);
  return h;
}

export function parseHeader(bytes) {
  if (bytes.length < HEADER_LEN) throw new CapsuleError('NOT_CAPSULE', 'This object is not a Shelby Capsule.');
  if (td.decode(bytes.subarray(0, 6)) !== MAGIC) {
    throw new CapsuleError('NOT_CAPSULE', 'This object is not a Shelby Capsule.');
  }
  const flags = bytes[6];
  const mode = bytes[7];
  return {
    encrypted: (flags & FLAG_ENCRYPTED) !== 0,
    mode,
    salt: bytes.slice(8, 24),
    prefix: bytes.slice(24, 32),
    iterations: readU32(bytes, 32),
  };
}

/**
 * Build a capsule from [{ path, file }] where file is a File/Blob.
 * Resolves to { blob, manifest, mode, encrypted, linkKeyB64 }.
 */
export async function createCapsule({
  files,
  name,
  mode = MODE_NONE,
  passphrase = '',
  iterations = KDF_ITERATIONS,
  onProgress,
}) {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new CapsuleError('INSECURE_CONTEXT', 'Browser encryption needs a secure context — open this app over https:// or localhost.');
  }
  if (!files || files.length === 0) throw new CapsuleError('EMPTY', 'Add at least one file to build a capsule.');
  if (![MODE_NONE, MODE_KEY, MODE_PASSPHRASE].includes(mode)) {
    throw new CapsuleError('BAD_MODE', 'Unknown protection mode.');
  }
  if (mode === MODE_PASSPHRASE && String(passphrase).length < 8) {
    throw new CapsuleError('WEAK_PASSPHRASE', 'Use a passphrase of at least 8 characters.');
  }
  const entries = [];
  const seen = new Set();
  for (const f of files) {
    const path = normalizePath(f.path || f.file?.name || 'file');
    if (seen.has(path)) throw new CapsuleError('DUP_PATH', `Duplicate path in capsule: ${path}`);
    seen.add(path);
    entries.push({ path, file: f.file, size: f.file.size });
  }

  const totalRaw = entries.reduce((a, e) => a + e.size, 0);
  const report = (phase, done, total, extra) => {
    if (onProgress) onProgress({ phase, done, total: total || 1, ...(extra || {}) });
  };

  // 1. Hash every file (this is the "packing" pass; bytes are read once for the manifest).
  const manifestFiles = [];
  let hashed = 0;
  for (const e of entries) {
    const sha256 = await sha256Blob(e.file);
    hashed += e.size;
    manifestFiles.push({ path: e.path, size: e.size, mime: guessMime(e.path), sha256 });
    report('packing', hashed, Math.max(totalRaw, 1), { label: e.path });
    await new Promise((r) => setTimeout(r, 0));
  }

  const manifest = {
    format: 'sbcap',
    v: 1,
    name: String(name || 'capsule').trim() || 'capsule',
    createdAt: new Date().toISOString(),
    encrypted: mode !== MODE_NONE,
    files: manifestFiles,
  };
  const manifestBytes = utf8(JSON.stringify(manifest));

  if (mode === MODE_NONE) {
    report('packing', 1, 1);
    const header = buildHeader({ encrypted: false, mode: MODE_NONE });
    const blob = new Blob(
      [header, u32(manifestBytes.length), manifestBytes, ...entries.map((e) => e.file)],
      { type: CAPSULE_CONTENT_TYPE },
    );
    return { blob, manifest, mode, encrypted: false, linkKeyB64: null, iterations: 0 };
  }

  let salt = new Uint8Array(16);
  let prefix = randomBytes(8);
  let key;
  let linkKeyB64 = null;
  if (mode === MODE_KEY) {
    linkKeyB64 = generateLinkKey();
    key = await importRawKey(fromBase64Url(linkKeyB64));
  } else {
    salt = randomBytes(16);
    key = await derivePassphraseKey(passphrase, salt, iterations);
  }

  const header = buildHeader({
    encrypted: true,
    mode,
    salt,
    prefix,
    iterations: mode === MODE_PASSPHRASE ? iterations : 0,
  });

  const inner = new Blob([u32(manifestBytes.length), manifestBytes, ...entries.map((e) => e.file)]);
  const totalChunks = Math.max(1, Math.ceil(inner.size / CHUNK_SIZE));
  const chunks = [];
  for (let i = 0; i < totalChunks; i++) {
    const sliceBuf = await inner.slice(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, inner.size)).arrayBuffer();
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonceFor(prefix, i), additionalData: aadFor(i), tagLength: 128 },
      key,
      sliceBuf,
    );
    chunks.push(new Uint8Array(ct));
    report('sealing', Math.min((i + 1) * CHUNK_SIZE, inner.size), inner.size);
    await new Promise((r) => setTimeout(r, 0));
  }
  const blob = new Blob([header, ...chunks], { type: CAPSULE_CONTENT_TYPE });
  return { blob, manifest, mode, encrypted: true, linkKeyB64, iterations: mode === MODE_PASSPHRASE ? iterations : 0 };
}

function parseManifest(bytes) {
  let manifest;
  try {
    manifest = JSON.parse(td.decode(bytes));
  } catch {
    throw new CapsuleError('CORRUPT', 'Capsule manifest is not valid JSON.');
  }
  if (!manifest || !Array.isArray(manifest.files)) {
    throw new CapsuleError('CORRUPT', 'Capsule manifest is incomplete.');
  }
  return manifest;
}

function assembleResult(manifest, dataBytes, dataStart, header) {
  const files = [];
  let off = dataStart;
  for (const f of manifest.files) {
    const size = Number(f.size) || 0;
    if (off + size > dataBytes.length) throw new CapsuleError('CORRUPT', 'Capsule payload is truncated.');
    const slice = dataBytes.subarray(off, off + size);
    const mime = f.mime || guessMime(f.path);
    files.push({
      path: normalizePath(f.path),
      size,
      mime,
      sha256: f.sha256 || '',
      blob: new Blob([slice], { type: mime }),
    });
    off += size;
  }
  return { manifest, files, encrypted: header.encrypted, mode: header.mode };
}

/**
 * Open a capsule. Throws CapsuleError with codes KEY_REQUIRED,
 * PASSPHRASE_REQUIRED, BAD_KEY, NOT_CAPSULE, CORRUPT.
 */
export async function openCapsule(buffer, { keyB64, passphrase, onProgress } = {}) {
  const bytes = new Uint8Array(buffer);
  const header = parseHeader(bytes);
  const report = (phase, done, total) => onProgress && onProgress({ phase, done, total: total || 1 });

  if (!header.encrypted) {
    if (HEADER_LEN + 4 > bytes.length) throw new CapsuleError('CORRUPT', 'Capsule manifest is truncated.');
    const mlen = readU32(bytes, HEADER_LEN);
    if (HEADER_LEN + 4 + mlen > bytes.length) throw new CapsuleError('CORRUPT', 'Capsule manifest is truncated.');
    const manifest = parseManifest(bytes.subarray(HEADER_LEN + 4, HEADER_LEN + 4 + mlen));
    report('opening', bytes.length, bytes.length);
    return assembleResult(manifest, bytes, HEADER_LEN + 4 + mlen, header);
  }

  let key;
  if (header.mode === MODE_KEY) {
    if (!keyB64) {
      throw new CapsuleError('KEY_REQUIRED', 'This capsule is sealed with a key. Paste its decryption key to open it.');
    }
    let raw;
    try {
      raw = fromBase64Url(String(keyB64).trim());
    } catch {
      throw new CapsuleError('BAD_KEY', 'That decryption key is not valid.');
    }
    key = await importRawKey(raw);
  } else if (header.mode === MODE_PASSPHRASE) {
    if (!passphrase) {
      throw new CapsuleError('PASSPHRASE_REQUIRED', 'This capsule is sealed with a passphrase. Enter it to open.');
    }
    key = await derivePassphraseKey(passphrase, header.salt, header.iterations || KDF_ITERATIONS);
  } else {
    throw new CapsuleError('CORRUPT', 'Capsule header is invalid.');
  }

  if (bytes.length <= HEADER_LEN) throw new CapsuleError('CORRUPT', 'Capsule payload is missing.');
  const payloadLen = bytes.length - HEADER_LEN;
  const plainChunks = [];
  let off = HEADER_LEN;
  let index = 0;
  let plainSize = 0;
  while (off < bytes.length) {
    const remain = bytes.length - off;
    const ctLen = Math.min(CHUNK_SIZE + 16, remain);
    const ct = bytes.subarray(off, off + ctLen);
    let pt;
    try {
      pt = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: nonceFor(header.prefix, index), additionalData: aadFor(index), tagLength: 128 },
          key,
          ct,
        ),
      );
    } catch {
      throw new CapsuleError(
        'BAD_KEY',
        header.mode === MODE_PASSPHRASE
          ? 'Wrong passphrase, or the capsule is corrupted.'
          : 'Wrong decryption key, or the capsule is corrupted.',
      );
    }
    plainChunks.push(pt);
    plainSize += pt.length;
    off += ctLen;
    index++;
    report('opening', off - HEADER_LEN, payloadLen);
  }

  const inner = new Uint8Array(plainSize);
  let p = 0;
  for (const c of plainChunks) {
    inner.set(c, p);
    p += c.length;
  }
  if (inner.length < 4) throw new CapsuleError('CORRUPT', 'Capsule manifest is truncated.');
  const mlen = readU32(inner, 0);
  if (4 + mlen > inner.length) throw new CapsuleError('CORRUPT', 'Capsule manifest is truncated.');
  const manifest = parseManifest(inner.subarray(4, 4 + mlen));
  return assembleResult(manifest, inner, 4 + mlen, header);
}

/** Re-hash decrypted files and compare against manifest sha256 values. */
export async function verifyFiles(files) {
  const results = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const actual = await sha256Blob(f.blob);
    results.push({ path: f.path, ok: !f.sha256 || actual === f.sha256 });
    await new Promise((r) => setTimeout(r, 0));
  }
  return results;
}
