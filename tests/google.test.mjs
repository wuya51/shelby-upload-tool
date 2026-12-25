import test from 'node:test';
import assert from 'node:assert/strict';
import { getDeploymentGoogleClientId } from '../src/lib/google.js';

test('ships a public Google OAuth web Client ID for the live origin', () => {
  const id = getDeploymentGoogleClientId();
  assert.match(id, /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/);
  assert.ok(!id.includes('GOCSPX-'), 'must never expose a Client Secret');
});
