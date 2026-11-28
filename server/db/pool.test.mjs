import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { attachPoolErrorHandler, createPoolOptions } from './pool.mjs';

test('PostgreSQL pool requires a PostgreSQL connection URL', () => {
  assert.throws(() => createPoolOptions({}), /DATABASE_URL is required/);
  assert.throws(() => createPoolOptions({ DATABASE_URL: 'https://example.com' }), /postgres or postgresql/);
  assert.throws(() => createPoolOptions({ DATABASE_URL: 'not a url' }), /valid PostgreSQL/);
});

test('pool options use bounded connections and verify TLS when required', () => {
  const options = createPoolOptions({
    DATABASE_URL: 'postgresql://user:secret@db.example.test:5432/devicecontrol',
    DATABASE_SSL: 'require',
  });
  assert.equal(options.max, 10);
  assert.equal(options.connectionTimeoutMillis, 10_000);
  assert.deepEqual(options.ssl, { rejectUnauthorized: true });
  assert.equal(options.application_name, 'devicecontrol-server');
});

test('pool rejects unknown TLS modes', () => {
  assert.throws(() => createPoolOptions({
    DATABASE_URL: 'postgres://user:secret@db.example.test/db',
    DATABASE_SSL: 'sometimes',
  }), /DATABASE_SSL/);
});

test('production PostgreSQL connections require certificate-verified TLS', () => {
  const base = { DATABASE_URL: 'postgresql://user:secret@db.example.test:5432/devicecontrol', NODE_ENV: 'production' };
  assert.throws(() => createPoolOptions(base), /mandatory in production/);
  assert.throws(() => createPoolOptions({ ...base, DATABASE_SSL: 'disable' }), /mandatory in production/);
  assert.throws(() => createPoolOptions({ ...base, DATABASE_SSL: 'no-verify' }), /mandatory in production/);
  assert.deepEqual(createPoolOptions({ ...base, DATABASE_SSL: 'require' }).ssl, { rejectUnauthorized: true });
});

test('production permits plaintext only for an explicitly declared private single-label database endpoint', () => {
  const base = {
    DATABASE_URL: 'postgresql://user:secret@theglobalinformationnetwork:5432/devicecontrol',
    DATABASE_SSL: 'disable',
    DATABASE_PRIVATE_NETWORK: 'true',
    NODE_ENV: 'production',
  };
  assert.equal(createPoolOptions(base).ssl, false);
  assert.throws(() => createPoolOptions({ ...base, DATABASE_PRIVATE_NETWORK: 'false' }), /mandatory in production/);
  assert.throws(() => createPoolOptions({ ...base, DATABASE_URL: 'postgresql://user:secret@db.example.test:5432/devicecontrol' }), /mandatory in production/);
  assert.throws(() => createPoolOptions({ ...base, DATABASE_URL: 'postgresql://user:secret@localhost:5432/devicecontrol' }), /mandatory in production/);
});

test('idle pool errors are handled and log only a bounded error code', () => {
  const pool = new EventEmitter();
  const output = [];
  attachPoolErrorHandler(pool, (line) => output.push(line));
  pool.emit('error', Object.assign(new Error('postgres://user:secret@db.example.test'), { code: 'ECONNRESET' }));
  pool.emit('error', Object.assign(new Error('sensitive diagnostic'), { code: 'bad code with spaces' }));
  assert.deepEqual(output, ['database_pool_error ECONNRESET\n', 'database_pool_error unknown\n']);
  assert.doesNotMatch(output.join(''), /secret|db\.example|sensitive/);
});
