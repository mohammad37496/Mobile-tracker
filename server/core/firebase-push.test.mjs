import test from 'node:test';
import assert from 'node:assert/strict';
import { sealPushToken, openPushToken, createFirebasePushSender } from './firebase-push.mjs';

const key = Buffer.alloc(32, 7).toString('base64');

test('Firebase registration tokens are authenticated-encrypted and round-trip only with the right key', () => {
  const token = 'firebase-registration-token-value-long-enough';
  const sealed = sealPushToken(token, key);
  assert.notEqual(sealed.ciphertext, Buffer.from(token).toString('base64'));
  assert.equal(openPushToken(sealed, key), token);
  assert.throws(() => openPushToken(sealed, Buffer.alloc(32, 8).toString('base64')));
});

test('Firebase token sealing rejects malformed token and missing encryption configuration', () => {
  assert.throws(() => sealPushToken('short', key), (error) => error.code === 'invalid_push_token');
  assert.throws(() => sealPushToken('valid-token-value-that-is-long-enough', ''), (error) => error.code === 'push_token_encryption_unavailable');
});

test('Firebase sender fails closed as not configured when service credentials are absent', async () => {
  const sender = createFirebasePushSender({});
  assert.deepEqual(await sender.sendSyncRequest({}, new Date().toISOString()), { status: 'not_configured' });
});
