import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createApiChildEnv, createWorkerChildEnv, superviseChildren } from './combined-host.mjs';

class FakeChild extends EventEmitter {
  exitCode = null;
  signalCode = null;
  signals = [];

  kill(signal) {
    this.signals.push(signal);
    this.signalCode = signal;
    queueMicrotask(() => this.emit('exit', null, signal));
    return true;
  }
}

test('combined host stops the sibling and fails when either service exits unexpectedly', async () => {
  const children = [new FakeChild(), new FakeChild()];
  let spawned = 0;
  const run = superviseChildren({
    spawnChild: () => children[spawned++],
    signalSource: new EventEmitter(),
    childEntries: ['api.mjs', 'worker.mjs'],
    shutdownTimeoutMs: 50,
  });
  children[0].exitCode = 1;
  children[0].emit('exit', 1, null);
  await assert.rejects(run, /api\.mjs exited with code 1/);
  assert.deepEqual(children[1].signals, ['SIGTERM']);
});

test('combined host forwards termination and resolves after both services stop', async () => {
  const children = [new FakeChild(), new FakeChild()];
  const signals = new EventEmitter();
  let spawned = 0;
  const run = superviseChildren({
    spawnChild: () => children[spawned++],
    signalSource: signals,
    childEntries: ['api.mjs', 'worker.mjs'],
    shutdownTimeoutMs: 50,
  });
  signals.emit('SIGTERM');
  await run;
  assert.deepEqual(children.map((child) => child.signals), [['SIGTERM'], ['SIGTERM']]);
});

test('combined host limits owner credentials to API and storage credentials to worker', () => {
  const source = {
    DATABASE_URL: 'postgresql://db.invalid/private',
    DATABASE_SSL: 'require',
    OWNER_PASSWORD_HASH: 'hash-only',
    AUTH_JWT_SECRET: 'test-secret',
    OBJECT_STORAGE_SECRET_ACCESS_KEY: 'storage-secret',
    FIREBASE_SERVICE_ACCOUNT_JSON: '{"private_key":"not-a-real-key"}',
    FCM_TOKEN_ENCRYPTION_KEY: 'server-only-key',
    DEVICE_CONSENT_VERSION: 'device-health-v7',
    OWNER_GRANT_VERSION: 'owner-grant-v4',
    DEVICE_PRIVACY_NOTICE_VERSION: 'privacy-notice-v3',
    WORKER_POLL_INTERVAL_MS: '1500',
  };
  const api = createApiChildEnv(source);
  const worker = createWorkerChildEnv(source);
  assert.equal(api.DATABASE_URL, source.DATABASE_URL);
  assert.equal(api.OWNER_PASSWORD_HASH, source.OWNER_PASSWORD_HASH);
  assert.equal(api.OBJECT_STORAGE_SECRET_ACCESS_KEY, undefined);
  assert.equal(api.WORKER_POLL_INTERVAL_MS, undefined);
  assert.equal(api.FIREBASE_SERVICE_ACCOUNT_JSON, source.FIREBASE_SERVICE_ACCOUNT_JSON);
  assert.equal(api.FCM_TOKEN_ENCRYPTION_KEY, source.FCM_TOKEN_ENCRYPTION_KEY);
  assert.equal(worker.DATABASE_URL, source.DATABASE_URL);
  assert.equal(worker.OBJECT_STORAGE_SECRET_ACCESS_KEY, source.OBJECT_STORAGE_SECRET_ACCESS_KEY);
  assert.equal(worker.OWNER_PASSWORD_HASH, undefined);
  assert.equal(worker.AUTH_JWT_SECRET, undefined);
  assert.equal(worker.FIREBASE_SERVICE_ACCOUNT_JSON, undefined);
  assert.equal(worker.FCM_TOKEN_ENCRYPTION_KEY, undefined);
  assert.equal(worker.DEVICE_CONSENT_VERSION, source.DEVICE_CONSENT_VERSION);
  assert.equal(worker.OWNER_GRANT_VERSION, source.OWNER_GRANT_VERSION);
  assert.equal(worker.DEVICE_PRIVACY_NOTICE_VERSION, source.DEVICE_PRIVACY_NOTICE_VERSION);
});

test('Docker starts the supervisor directly as PID 1 and healthchecks API liveness', async () => {
  const dockerfile = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /CMD \["node", "worker\/combined-host\.mjs"\]/);
  assert.match(dockerfile, /\/healthz/);
  assert.doesNotMatch(dockerfile, /Dockerfile\.worker/);
});
