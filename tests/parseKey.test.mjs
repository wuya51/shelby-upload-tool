import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCredentials } from '../src/lib/parseKey.js';

const ID = 'SHLBtestdemo000000000000000000';
const SECRET = 'shelby_test_secret_demo_000000000000000000';

test('parses console-style labelled lines', () => {
  const out = parseCredentials(`Access key ID: ${ID}\nSecret access key: ${SECRET}`);
  assert.equal(out.accessKeyId, ID);
  assert.equal(out.secretAccessKey, SECRET);
  assert.equal(out.bucket, '');
  assert.equal(out.found, true);
});

test('parses bare values without labels', () => {
  const out = parseCredentials(`${ID}\n${SECRET}\n`);
  assert.equal(out.accessKeyId, ID);
  assert.equal(out.secretAccessKey, SECRET);
});

test('parses a boto3 snippet and its BUCKET constant', () => {
  const text = [
    'import boto3',
    's3 = boto3.client(',
    `  aws_access_key_id="${ID}",`,
    `  aws_secret_access_key="${SECRET}",`,
    ')',
    'BUCKET = "my-first-shelby-bucket"',
  ].join('\n');
  const out = parseCredentials(text);
  assert.equal(out.accessKeyId, ID);
  assert.equal(out.secretAccessKey, SECRET);
  assert.equal(out.bucket, 'my-first-shelby-bucket');
});

test('parses rclone continuation lines', () => {
  const text = [
    'rclone config create cap s3 \\',
    'provider=Other \\',
    `access_key_id="${ID}" \\`,
    `secret_access_key="${SECRET}" \\`,
    'endpoint=https://s3.beta.shelby.xyz \\',
    'region=default \\',
    'force_path_style=true',
    'BUCKET=my-first-shelby-bucket',
  ].join('\n');
  const out = parseCredentials(text);
  assert.equal(out.accessKeyId, ID);
  assert.equal(out.secretAccessKey, SECRET);
  assert.equal(out.bucket, 'my-first-shelby-bucket');
});

test('parses single-line JSON', () => {
  const out = parseCredentials(
    JSON.stringify({ bucket: 'cap-bucket', accessKeyId: ID, secretAccessKey: SECRET }),
  );
  assert.equal(out.accessKeyId, ID);
  assert.equal(out.secretAccessKey, SECRET);
  assert.equal(out.bucket, 'cap-bucket');
});

test('ignores placeholder secrets and template buckets', () => {
  const text = [
    'aws_access_key_id = "SHLBtestdemo000000000000000000"',
    'aws_secret_access_key = "<your-api-key>"',
    'BUCKET = "${MY_BUCKET}"',
  ].join('\n');
  const out = parseCredentials(text);
  assert.equal(out.accessKeyId, ID);
  assert.equal(out.secretAccessKey, '');
  assert.equal(out.bucket, '');
  assert.equal(out.found, true);
});

test('reports nothing found for unrelated text', () => {
  const out = parseCredentials('hello world\nno keys here');
  assert.equal(out.found, false);
  assert.equal(out.accessKeyId, '');
  assert.equal(out.secretAccessKey, '');
  assert.equal(out.bucket, '');
});
