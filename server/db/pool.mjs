import pg from 'pg';
import { isIP, Socket } from 'node:net';
import { lookup as dnsLookup } from 'node:dns';

const { Pool } = pg;

const databaseConfigurationError = (message) => Object.assign(new Error(message), { code: 'database_configuration_invalid' });

function isPrivateNetworkAddress(address) {
  if (isIP(address) === 4) {
    const [first, second] = address.split('.').map(Number);
    return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
  }
  if (isIP(address) === 6) {
    const first = address.toLowerCase().split(':')[0];
    return first.startsWith('fc') || first.startsWith('fd');
  }
  return false;
}

export function createPrivateNetworkStreamFactory({ lookup = dnsLookup, socketFactory = () => new Socket() } = {}) {
  return () => {
    const socket = socketFactory();
    const connect = socket.connect.bind(socket);
    socket.connect = (port, host) => {
      lookup(host, { all: true, verbatim: true }, (error, addresses) => {
        if (socket.destroyed) return;
        if (error || !Array.isArray(addresses) || addresses.length === 0 || addresses.some(({ address }) => !isPrivateNetworkAddress(address))) {
          const failure = Object.assign(databaseConfigurationError('Private PostgreSQL endpoint must resolve only to RFC1918 or IPv6 unique-local addresses.'), {
            code: 'database_private_network_address_invalid',
          });
          socket.destroy(failure);
          return;
        }
        connect({ port, host: addresses[0].address });
      });
      return socket;
    };
    return socket;
  };
}

export function createPoolOptions(env = process.env) {
  const connectionString = env.DATABASE_URL?.trim();
  if (!connectionString) throw Object.assign(new Error('DATABASE_URL is required.'), { code: 'database_configuration_missing' });

  let parsed;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw databaseConfigurationError('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw databaseConfigurationError('DATABASE_URL must use the postgres or postgresql protocol.');
  }

  const sslMode = env.DATABASE_SSL?.trim().toLowerCase();
  if (sslMode && !['disable', 'require', 'no-verify'].includes(sslMode)) {
    throw databaseConfigurationError('DATABASE_SSL must be disable, require, or no-verify.');
  }
  const privateServiceHostname = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(parsed.hostname)
    && parsed.hostname.toLowerCase() !== 'localhost'
    && isIP(parsed.hostname) === 0;
  const explicitlyPrivateUnencrypted = sslMode === 'disable'
    && env.DATABASE_PRIVATE_NETWORK === 'true'
    && privateServiceHostname;
  if (env.NODE_ENV === 'production' && sslMode !== 'require' && !explicitlyPrivateUnencrypted) {
    throw databaseConfigurationError('DATABASE_SSL=require is mandatory in production.');
  }

  return {
    connectionString,
    ...(explicitlyPrivateUnencrypted ? { stream: createPrivateNetworkStreamFactory() } : {}),
    ...(sslMode === 'require' ? { ssl: { rejectUnauthorized: true } } : {}),
    ...(sslMode === 'no-verify' ? { ssl: { rejectUnauthorized: false } } : {}),
    ...(sslMode === 'disable' ? { ssl: false } : {}),
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'devicecontrol-server',
  };
}

let sharedPool;

export function attachPoolErrorHandler(pool, write = (line) => process.stderr.write(line)) {
  pool.on('error', (error) => {
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code) ? error.code : 'unknown';
    write(`database_pool_error ${code}\n`);
  });
  return pool;
}

export function getDatabasePool() {
  sharedPool ??= attachPoolErrorHandler(new Pool(createPoolOptions()));
  return sharedPool;
}

export async function closeDatabasePool() {
  if (!sharedPool) return;
  const pool = sharedPool;
  sharedPool = undefined;
  await pool.end();
}
