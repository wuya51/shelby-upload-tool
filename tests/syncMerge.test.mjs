import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYNC_APP,
  SYNC_VERSION,
  connectionFingerprint,
  emptySnapshot,
  mergeSnapshots,
  normalizeSnapshot,
} from '../src/lib/syncMerge.js';

const conn = (over = {}) => ({
  endpoint: 'https://s3.beta.shelby.xyz',
  region: 'default',
  bucket: 'my-first-shelby-bucket',
  accessKeyId: 'SHLBAAAAAAAA',
  secretAccessKey: 'shelby_aaaaaaaaaaaaaaaaaaaaaaaa',
  savedAt: '2026-12-25T01:00:00.000Z',
  ...over,
});

test('empty snapshot has the expected shape', () => {
  const snap = emptySnapshot();
  assert.equal(snap.app, SYNC_APP);
  assert.equal(snap.version, SYNC_VERSION);
  assert.deepEqual(snap.connections, []);
  assert.deepEqual(snap.vault, {});
});

test('normalizeSnapshot drops malformed connections, duplicates and bad vault entries', () => {
  const out = normalizeSnapshot({
    app: 'something-else',
    updatedAt: '2026-12-25T02:00:00.000Z',
    connections: [
      conn(),
      conn({ savedAt: '2026-12-25T03:00:00.000Z' }), // same fingerprint → first kept per loop
      { ...conn({ bucket: 'other' }), secretAccessKey: '' },
      { ...conn({ bucket: 'bad-endpoint' }), endpoint: 'ftp://nope' },
      null,
      'text',
    ],
    vault: {
      'caps/a.sbcap': { mode: 'key', keyB64: 'abc', name: 'a', size: 12, savedAt: '2026-12-25T01:00:00.000Z' },
      'caps/b.sbcap': { mode: 'key', keyB64: '', name: 'b' },
      'caps/c.sbcap': { mode: 'passphrase', keyB64: '', name: 'c', size: 3, savedAt: '2026-12-25T01:00:00.000Z' },
      'caps/d.sbcap': 'junk',
    },
  });
  assert.equal(out.connections.length, 1);
  assert.equal(out.connections[0].savedAt, '2026-12-25T01:00:00.000Z');
  assert.deepEqual(Object.keys(out.vault).sort(), ['caps/a.sbcap', 'caps/c.sbcap']);
  assert.equal(out.vault['caps/b.sbcap'], undefined);
});

test('mergeSnapshots is a union and keeps the newer copy of each entry', () => {
  const local = {
    updatedAt: '2026-12-25T01:00:00.000Z',
    connections: [conn(), conn({ bucket: 'only-local', accessKeyId: 'SHLBLOCAL', savedAt: '2026-12-25T01:00:00.000Z' })],
    vault: {
      'caps/shared.sbcap': { mode: 'key', keyB64: 'old', savedAt: '2026-12-25T01:00:00.000Z' },
      'caps/local.sbcap': { mode: 'key', keyB64: 'loc', savedAt: '2026-12-25T01:00:00.000Z' },
    },
  };
  const remote = {
    updatedAt: '2026-12-25T05:00:00.000Z',
    connections: [
      conn({ savedAt: '2026-12-25T04:00:00.000Z' }),
      conn({ bucket: 'only-remote', accessKeyId: 'SHLBREMOTE', savedAt: '2026-12-25T05:00:00.000Z' }),
    ],
    vault: {
      'caps/shared.sbcap': { mode: 'key', keyB64: 'new', savedAt: '2026-12-25T05:00:00.000Z' },
      'caps/remote.sbcap': { mode: 'passphrase', keyB64: '', savedAt: '2026-12-25T05:00:00.000Z' },
    },
  };

  const merged = mergeSnapshots(local, remote);
  assert.equal(merged.connections.length, 3);
  const byBucket = Object.fromEntries(merged.connections.map((c) => [c.bucket, c]));
  assert.equal(byBucket['my-first-shelby-bucket'].savedAt, '2026-12-25T04:00:00.000Z');
  assert.ok(byBucket['only-local']);
  assert.ok(byBucket['only-remote']);
  assert.equal(merged.updatedAt, '2026-12-25T05:00:00.000Z');
  assert.deepEqual(Object.keys(merged.vault).sort(), ['caps/local.sbcap', 'caps/remote.sbcap', 'caps/shared.sbcap']);
  assert.equal(merged.vault['caps/shared.sbcap'].keyB64, 'new');

  // inputs untouched
  assert.equal(local.connections.length, 2);
  assert.equal(local.vault['caps/shared.sbcap'].keyB64, 'old');

  // merging the same pair from the other side yields the same picture
  const mirror = mergeSnapshots(remote, local);
  assert.deepEqual(mirror.connections.map((c) => c.bucket).sort(), merged.connections.map((c) => c.bucket).sort());
  assert.equal(mirror.vault['caps/shared.sbcap'].keyB64, 'new');
});

test('connectionFingerprint ignores whitespace and case, and changes with the bucket or key', () => {
  const a = conn();
  const b = conn({ bucket: '  MY-FIRST-SHELBY-BUCKET ', accessKeyId: ' shlbaaaaaaaa ' });
  assert.equal(connectionFingerprint(a), connectionFingerprint(b));
  assert.notEqual(connectionFingerprint(a), connectionFingerprint(conn({ bucket: 'other' })));
  assert.notEqual(connectionFingerprint(a), connectionFingerprint(conn({ accessKeyId: 'SHLBBBBBBBBB' })));
  // A rotated secret for the same key + bucket is still the same saved connection.
  assert.equal(connectionFingerprint(a), connectionFingerprint(conn({ secretAccessKey: 'rotated' })));
});
