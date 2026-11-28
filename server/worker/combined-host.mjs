import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const entries = [
  fileURLToPath(new URL('../http/server.mjs', import.meta.url)),
  fileURLToPath(new URL('./data-request-worker.mjs', import.meta.url)),
];
const OWNER_AUTH_ENV = [
  'OWNER_USERNAME', 'OWNER_PASSWORD_HASH', 'OWNER_USER_ID', 'OWNER_ACCOUNT_ID',
  'AUTH_JWT_SECRET', 'AUTH_JWT_ISSUER', 'AUTH_JWT_AUDIENCE', 'AUTH_JWT_MAX_TTL_SECONDS',
  'WEB_ORIGIN', 'DEVICE_CONSENT_VERSION', 'OWNER_GRANT_VERSION',
];
const OBJECT_STORAGE_ENV = [
  'OBJECT_STORAGE_ENDPOINT', 'OBJECT_STORAGE_BUCKET', 'OBJECT_STORAGE_REGION',
  'OBJECT_STORAGE_ACCESS_KEY_ID', 'OBJECT_STORAGE_SECRET_ACCESS_KEY',
  'OBJECT_STORAGE_MAX_FILE_BYTES', 'OBJECT_STORAGE_QUARANTINE_PREFIX',
  'MALWARE_SCANNER_HOST', 'MALWARE_SCANNER_PORT', 'MALWARE_SCANNER_TIMEOUT_MS',
  'FILE_UPLOAD_ALLOWED_MIME_TYPES', 'ALLOWED_UPLOAD_ORIGINS',
];
const FIREBASE_SERVER_ENV = ['FIREBASE_SERVICE_ACCOUNT_JSON', 'FCM_TOKEN_ENCRYPTION_KEY'];

function withoutKeys(source, keys) {
  const result = { ...source };
  for (const key of keys) delete result[key];
  return result;
}

export function createApiChildEnv(source = process.env) {
  return withoutKeys(source, OBJECT_STORAGE_ENV.concat(['WORKER_ID', 'WORKER_POLL_INTERVAL_MS']));
}

export function createWorkerChildEnv(source = process.env) {
  return withoutKeys(source, OWNER_AUTH_ENV.concat(FIREBASE_SERVER_ENV));
}

export async function superviseChildren({
  spawnChild = spawn,
  signalSource = process,
  childEntries = entries,
  sourceEnv = process.env,
  shutdownTimeoutMs = 20_000,
} = {}) {
  const children = childEntries.map((entry, index) => spawnChild(process.execPath, [entry], {
    env: index === 0 ? createApiChildEnv(sourceEnv) : createWorkerChildEnv(sourceEnv),
    stdio: 'inherit',
    windowsHide: true,
  }));
  let stopping = false;
  let failure = null;
  const settled = new Set();
  let resolveStop;
  const stopRequested = new Promise((resolve) => { resolveStop = resolve; });
  const requestStop = (error = null) => {
    if (error && !failure) failure = error;
    if (stopping) return;
    stopping = true;
    resolveStop();
  };
  const onSignal = () => requestStop();
  signalSource.on('SIGINT', onSignal);
  signalSource.on('SIGTERM', onSignal);

  for (const [index, child] of children.entries()) {
    child.once('error', (error) => {
      settled.add(child);
      requestStop(new Error(`Unable to start ${childEntries[index]}: ${error.message}`));
    });
    child.once('exit', (code, signal) => {
      settled.add(child);
      if (code !== null && code !== 0 && !failure) failure = new Error(`${childEntries[index]} exited with code ${code}.`);
      if (!stopping) requestStop(new Error(`${childEntries[index]} exited unexpectedly (${signal || code || 'unknown'}).`));
    });
  }

  await stopRequested;
  signalSource.removeListener('SIGINT', onSignal);
  signalSource.removeListener('SIGTERM', onSignal);

  for (const child of children) {
    if (!settled.has(child) && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }

  const pending = children
    .filter((child) => !settled.has(child) && child.exitCode === null && child.signalCode === null)
    .map((child) => once(child, 'exit').catch(() => undefined));
  if (pending.length) {
    let timeout;
    await Promise.race([
      Promise.all(pending),
      new Promise((resolve) => {
        timeout = setTimeout(() => {
          for (const child of children) {
            if (!settled.has(child) && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          }
          resolve();
        }, shutdownTimeoutMs);
        timeout.unref?.();
      }),
    ]);
    if (timeout) clearTimeout(timeout);
  }

  if (failure) throw failure;
}

const entry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (entry) {
  superviseChildren().catch((error) => {
    process.stderr.write(`Mobile Tracker combined host failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
