import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { attachPoolErrorHandler, createPoolOptions, createPrivateNetworkStreamFactory } from './pool.mjs';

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
  assert.equal(typeof createPoolOptions(base).stream, 'function', 'plaintext private connections must validate resolved addresses before connecting');
  assert.throws(() => createPoolOptions({ ...base, DATABASE_PRIVATE_NETWORK: 'false' }), /mandatory in production/);
  assert.throws(() => createPoolOptions({ ...base, DATABASE_URL: 'postgresql://user:secret@db.example.test:5432/devicecontrol' }), /mandatory in production/);
  assert.throws(() => createPoolOptions({ ...base, DATABASE_URL: 'postgresql://user:secret@localhost:5432/devicecontrol' }), /mandatory in production/);
});

test('private plaintext PostgreSQL stream connects only to verified RFC1918 or IPv6 unique-local DNS answers', () => {
  class FakeSocket extends EventEmitter {
    setNoDelay() { return this; }
    connect(options) { this.connected = options; return this; }
    destroy(error) { this.destroyed = true; if (error) this.emit('error', error); return this; }
  }

  const privateSocket = new FakeSocket();
  let lookupOptions;
  const privateStream = createPrivateNetworkStreamFactory({
    socketFactory: () => privateSocket,
    lookup(host, options, callback) {
      assert.equal(host, 'db-internal');
      lookupOptions = options;
      callback(null, [{ address: '10.24.0.8', family: 4 }, { address: 'fd12:3456::8', family: 6 }]);
    },
  })();
  privateStream.on('error', () => {});
  privateStream.connect(5432, 'db-internal');
  assert.deepEqual(lookupOptions, { all: true, verbatim: true });
  assert.deepEqual(privateSocket.connected, { port: 5432, host: '10.24.0.8' });

  const publicSocket = new FakeSocket();
  const publicErrors = [];
  const publicStream = createPrivateNetworkStreamFactory({
    socketFactory: () => publicSocket,
    lookup(_host, _options, callback) {
      callback(null, [{ address: '10.24.0.8', family: 4 }, { address: '203.0.113.8', family: 4 }]);
    },
  })();
  publicStream.on('error', (error) => publicErrors.push(error));
  publicStream.connect(5432, 'db-internal');
  assert.equal(publicSocket.connected, undefined);
  assert.equal(publicSocket.destroyed, true);
  assert.equal(publicErrors[0]?.code, 'database_private_network_address_invalid');

  const timedOutSocket = new FakeSocket();
  let resolveTimedOutLookup;
  const timedOutStream = createPrivateNetworkStreamFactory({
    socketFactory: () => timedOutSocket,
    lookup(_host, _options, callback) { resolveTimedOutLookup = callback; },
  })();
  timedOutStream.connect(5432, 'db-internal');
  timedOutSocket.destroy();
  resolveTimedOutLookup(null, [{ address: '10.24.0.8', family: 4 }]);
  assert.equal(timedOutSocket.connected, undefined, 'late DNS completion must not reconnect a timed-out socket');

  const unresolvedSocket = new FakeSocket();
  const unresolvedErrors = [];
  const unresolvedStream = createPrivateNetworkStreamFactory({
    socketFactory: () => unresolvedSocket,
    lookup(_host, _options, callback) { callback(Object.assign(new Error('private DNS unavailable'), { code: 'ENOTFOUND' })); },
  })();
  unresolvedStream.on('error', (error) => unresolvedErrors.push(error));
  unresolvedStream.connect(5432, 'db-internal');
  assert.equal(unresolvedSocket.connected, undefined);
  assert.equal(unresolvedErrors[0]?.code, 'database_private_network_address_invalid');
  assert.doesNotMatch(unresolvedErrors[0]?.message ?? '', /private DNS unavailable|db-internal/);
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
