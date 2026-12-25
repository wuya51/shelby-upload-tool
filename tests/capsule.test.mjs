import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Sha256, sha256Blob } from '../src/lib/sha256.js';
import {
  createCapsule,
  openCapsule,
  verifyFiles,
  billingSummary,
  billedBytes,
  MODE_NONE,
  MODE_KEY,
  MODE_PASSPHRASE,
  KDF_ITERATIONS,
  BILLING_UNIT,
} from '../src/lib/capsule.js';

const fileOf = (bytes, name) => new File([bytes], name);

test('sha256 incremental matches node:crypto', async () => {
  for (const size of [0, 1, 55, 56, 64, 1000, 200000]) {
    const data = randomBytes(size);
    const h = new Sha256();
    // feed in awkward little slices to exercise buffering
    for (let i = 0; i < data.length; i += 977) h.update(data.subarray(i, Math.min(i + 977, data.length)));
    const expected = createHash('sha256').update(data).digest('hex');
    assert.equal(h.digestHex(), expected, `size ${size}`);
  }
  const blob = new Blob([randomBytes(3 * 1024 * 1024 + 17)]);
  assert.equal(await sha256Blob(blob), createHash('sha256').update(Buffer.from(await blob.arrayBuffer())).digest('hex'));
});

test('open capsule round-trips paths, metadata and content', async () => {
  const a = new TextEncoder().encode('hello capsule');
  const b = randomBytes(9000);
  const built = await createCapsule({
    files: [
      { path: 'docs/read me.txt', file: fileOf(a, 'read me.txt') },
      { path: 'data\\bin.dat', file: fileOf(b, 'bin.dat') },
      { path: 'empty.txt', file: fileOf(new Uint8Array(0), 'empty.txt') },
    ],
    name: 'Round Trip',
    mode: MODE_NONE,
  });
  assert.equal(built.encrypted, false);
  assert.equal(built.manifest.files.length, 3);
  assert.equal(built.manifest.files[1].path, 'data/bin.dat');
  assert.equal(built.manifest.files[0].sha256, createHash('sha256').update(a).digest('hex'));

  const opened = await openCapsule(await built.blob.arrayBuffer());
  assert.equal(opened.encrypted, false);
  assert.equal(opened.manifest.name, 'Round Trip');
  assert.deepEqual(opened.files.map((f) => f.path), ['docs/read me.txt', 'data/bin.dat', 'empty.txt']);
  assert.deepEqual(new Uint8Array(await opened.files[0].blob.arrayBuffer()), a);
  assert.deepEqual(new Uint8Array(await opened.files[1].blob.arrayBuffer()), new Uint8Array(b));
  assert.equal(opened.files[2].size, 0);

  const checks = await verifyFiles(opened.files);
  assert.ok(checks.every((c) => c.ok));
});

test('link-key capsule encrypts metadata and rejects wrong or missing keys', async () => {
  const payload = new TextEncoder().encode('top secret plans '.repeat(400));
  const built = await createCapsule({
    files: [{ path: 'secret/plan.txt', file: fileOf(payload, 'plan.txt') }],
    name: 'Vault',
    mode: MODE_KEY,
  });
  assert.equal(built.encrypted, true);
  assert.equal(built.manifest.encrypted, true);
  assert.match(built.linkKeyB64, /^[A-Za-z0-9_-]{43}$/);

  const raw = new Uint8Array(await built.blob.arrayBuffer());
  const probe = new TextDecoder('latin1').decode(raw);
  assert.ok(!probe.includes('secret/plan.txt'), 'file name must not leak into ciphertext');
  assert.ok(!probe.includes('top secret plans'), 'plaintext must not leak into ciphertext');
  assert.ok(!probe.includes('Vault'), 'capsule name must not leak into ciphertext');

  await assert.rejects(() => openCapsule(raw.buffer), (e) => e.code === 'KEY_REQUIRED');

  const wrongKey = Buffer.from(randomBytes(32)).toString('base64url');
  await assert.rejects(() => openCapsule(raw.buffer, { keyB64: wrongKey }), (e) => e.code === 'BAD_KEY');

  const opened = await openCapsule(raw.buffer, { keyB64: built.linkKeyB64 });
  assert.equal(opened.manifest.name, 'Vault');
  assert.deepEqual(new Uint8Array(await opened.files[0].blob.arrayBuffer()), payload);
});

test('passphrase capsule derives a key and detects wrong passphrases', async () => {
  const iterations = 5000; // fast KDF for the test only
  const built = await createCapsule({
    files: [{ path: 'photo.jpg', file: fileOf(randomBytes(1234), 'photo.jpg') }],
    name: 'Locked',
    mode: MODE_PASSPHRASE,
    passphrase: 'correct horse battery staple',
    iterations,
  });
  assert.equal(built.linkKeyB64, null);
  const raw = await built.blob.arrayBuffer();

  await assert.rejects(() => openCapsule(raw), (e) => e.code === 'PASSPHRASE_REQUIRED');
  await assert.rejects(
    () => openCapsule(raw, { passphrase: 'wrong passphrase' }),
    (e) => e.code === 'BAD_KEY',
  );
  const opened = await openCapsule(raw, { passphrase: 'correct horse battery staple' });
  assert.equal(opened.files[0].mime, 'image/jpeg');
  assert.equal((await verifyFiles(opened.files))[0].ok, true);

  const weak = await createCapsule({
    files: [{ path: 'a.txt', file: fileOf(new Uint8Array(1), 'a.txt') }],
    mode: MODE_PASSPHRASE,
    passphrase: 'short',
    iterations,
  }).catch((e) => e);
  assert.equal(weak.code, 'WEAK_PASSPHRASE');
});

test('encrypted capsules spanning several 4 MiB chunks round-trip', async () => {
  const payload = randomBytes(4 * 1024 * 1024 + 123456);
  const built = await createCapsule({
    files: [{ path: 'big.bin', file: fileOf(payload, 'big.bin') }],
    name: 'Chunked',
    mode: MODE_KEY,
  });
  const opened = await openCapsule(await built.blob.arrayBuffer(), { keyB64: built.linkKeyB64 });
  assert.deepEqual(new Uint8Array(await opened.files[0].blob.arrayBuffer()), new Uint8Array(payload));
});

test('billing summary applies the 10 MiB object minimum', () => {
  assert.equal(billedBytes(0), 0);
  assert.equal(billedBytes(1), BILLING_UNIT);
  assert.equal(billedBytes(BILLING_UNIT), BILLING_UNIT);
  assert.equal(billedBytes(BILLING_UNIT + 1), 2 * BILLING_UNIT);

  const loose = Array.from({ length: 300 }, () => 150 * 1024).reduce((a, b) => a + b, 0);
  const capsuleSize = loose + 9000;
  const summary = billingSummary(Array(300).fill(150 * 1024), capsuleSize);
  assert.equal(summary.looseBilled, 300 * BILLING_UNIT);
  assert.equal(summary.capsuleBilled, 5 * BILLING_UNIT); // ~43.9 MiB capsule -> 50 MiB
  assert.equal(summary.saved, 295 * BILLING_UNIT);
  assert.equal(summary.rawBytes, loose);

  const singleHuge = billingSummary([200 * BILLING_UNIT], 200 * BILLING_UNIT + 1000);
  assert.equal(singleHuge.saved, -BILLING_UNIT);

  // sanity: 600k is the production KDF cost
  assert.ok(KDF_ITERATIONS >= 100000);
});
