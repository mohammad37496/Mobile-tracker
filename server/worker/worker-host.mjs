import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeDatabasePool, getDatabasePool } from '../db/pool.mjs';
import { DataRequestRepository } from '../db/data-request-repository.mjs';
import { createWorkerHealthServer } from './worker-health-server.mjs';

const port = Number(process.env.PORT ?? 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535.');
const repository = new DataRequestRepository(getDatabasePool());

const server = createWorkerHealthServer(repository);

const worker = spawn(process.execPath, [new URL('./data-request-worker.mjs', import.meta.url).pathname], {
  env: process.env,
  stdio: 'inherit',
  windowsHide: true,
});
let stopping = false;
worker.once('error', () => { process.exitCode = 1; });
worker.once('exit', (code, signal) => {
  if (!stopping) {
    process.stderr.write(`Background worker exited unexpectedly (${signal || code || 'unknown'}).\n`);
    process.exitCode = 1;
    server.close();
    closeDatabasePool().catch(() => { process.exitCode = 1; });
  }
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '0.0.0.0', resolve);
});
process.stdout.write(`Mobile Tracker worker health endpoint listening on ${port}.\n`);

async function shutdown() {
  if (stopping) return;
  stopping = true;
  const childExited = once(worker, 'exit').catch(() => []);
  if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGTERM');
  await new Promise((resolve) => server.close(resolve));
  if (worker.exitCode === null && worker.signalCode === null) await childExited;
  await closeDatabasePool();
}

process.once('SIGINT', () => { shutdown().catch(() => { process.exitCode = 1; }); });
process.once('SIGTERM', () => { shutdown().catch(() => { process.exitCode = 1; }); });
