import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isWorkerSchemaReady } from './data-request-worker.mjs';
import { checkWorkerReadiness, WORKER_SCHEMA_REQUIRED_RELATIONS, WORKER_SCHEMA_REQUIRED_MIGRATIONS } from './schema-readiness.mjs';

const dataRequestRepositorySource = await readFile(new URL('../db/data-request-repository.mjs', import.meta.url), 'utf8');
const migrationRunnerSource = await readFile(new URL('../db/migrate.mjs', import.meta.url), 'utf8');
const memberCredentialsMigrationSource = await readFile(new URL('../db/migrations/0016_account_member_credentials.sql', import.meta.url), 'utf8');

function repositoryWithSchema({ missingRelation = null, latestMigration = true } = {}) {
  const queries = [];
  const tables = Object.fromEntries(WORKER_SCHEMA_REQUIRED_RELATIONS.map((relation) => [relation.split('.').at(-1), relation.split('.').at(-1) !== missingRelation]));
  return {
    queries,
    pool: {
      async query(sql) {
        queries.push(sql);
        if (queries.length === 1) {
          return { rows: [tables] };
        }
        return { rows: [{ latest_migration_applied: latestMigration }] };
      },
    },
  };
}

test('worker stays paused until migration metadata and durable job table exist', async () => {
  for (const missingRelation of ['schema_migrations', 'data_request_jobs']) {
    const repository = repositoryWithSchema({ missingRelation });
    assert.equal(await isWorkerSchemaReady(repository), false);
    assert.equal(repository.queries.length, 1);
  }
});

test('worker stays paused when any relation used by worker jobs or maintenance is missing', async () => {
  for (const relation of WORKER_SCHEMA_REQUIRED_RELATIONS) {
    const repository = repositoryWithSchema({ missingRelation: relation.split('.').at(-1) });
    assert.equal(await isWorkerSchemaReady(repository), false, `readiness must fail when ${relation} is missing`);
    assert.equal(repository.queries.length, 1, `must stop before migration checks when ${relation} is missing`);
    assert.ok(repository.queries[0].includes(relation), `readiness query must inspect ${relation}`);
  }
});

test('worker readiness inventory exactly matches repository, migration-ledger and credential SQL relations', () => {
  const workerSql = `${dataRequestRepositorySource}\n${migrationRunnerSource}\n${memberCredentialsMigrationSource}`;
  const sqlRelations = [...new Set(
    [...workerSql.matchAll(/devicecontrol\.[a-z_][a-z0-9_]*/gi)].map(([relation]) => relation.toLowerCase()),
  )].sort();
  assert.deepEqual([...WORKER_SCHEMA_REQUIRED_RELATIONS].sort(), sqlRelations);
});

test('worker stays paused until the FCM migration is recorded', async () => {
  const repository = repositoryWithSchema({ latestMigration: false });
  assert.equal(await isWorkerSchemaReady(repository), false);
  assert.equal(repository.queries.length, 2);
});

test('worker interrupts schema-readiness backoff on SIGTERM and exits before the host shutdown deadline', { skip: process.platform === 'win32' }, async (t) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./data-request-worker.mjs', import.meta.url))], {
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://127.0.0.1:1/mobile_tracker_shutdown_test',
      DATABASE_SSL: 'disable',
      WORKER_POLL_INTERVAL_MS: '30000',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });

  let stderr = '';
  const readinessFailure = new Promise((resolve, reject) => {
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.includes('Worker database check failed')) resolve();
    });
    child.once('error', reject);
  });
  await Promise.race([
    readinessFailure,
    delay(5000).then(() => { throw new Error(`Worker did not reach database backoff: ${stderr}`); }),
  ]);

  const stoppingAt = Date.now();
  child.kill('SIGTERM');
  const [code, signal] = await Promise.race([
    once(child, 'exit'),
    delay(2000).then(() => { throw new Error('Worker did not exit promptly after SIGTERM.'); }),
  ]);
  assert.equal(signal, null);
  assert.equal(code, 0);
  assert.ok(Date.now() - stoppingAt < 2000);
});

test('worker readiness requires every migration in the complete ordered ledger', async () => {
  const repository = repositoryWithSchema();
  assert.equal(await isWorkerSchemaReady(repository), true);
  assert.equal(repository.queries.length, 2);
  assert.equal(WORKER_SCHEMA_REQUIRED_MIGRATIONS.length, 16);
  assert.equal(new Set(WORKER_SCHEMA_REQUIRED_MIGRATIONS).size, 16);
  for (const migration of WORKER_SCHEMA_REQUIRED_MIGRATIONS) {
    assert.match(repository.queries[1], new RegExp(migration.replaceAll('.', '\\.')));
  }
  assert.match(repository.queries[1], /account_member_credentials/);
});

test('split-worker readiness reports pending schema and database errors instead of a false 200', async () => {
  assert.deepEqual(await checkWorkerReadiness(repositoryWithSchema({ latestMigration: false })), {
    ready: false,
    error: 'schema_migrations_pending',
  });
  assert.deepEqual(await checkWorkerReadiness({ pool: { query: async () => { throw Object.assign(new Error('unavailable'), { code: 'ECONNREFUSED' }); } } }), {
    ready: false,
    error: 'database_unavailable',
  });
  assert.deepEqual(await checkWorkerReadiness(repositoryWithSchema()), { ready: true, error: null });
});

test('worker migration ledger exactly matches every checked-in migration file', async () => {
  const migrationFiles = (await readdir(new URL('../db/migrations/', import.meta.url)))
    .filter((name) => /^\d+_[a-z0-9_-]+\.sql$/i.test(name))
    .sort();
  assert.deepEqual([...WORKER_SCHEMA_REQUIRED_MIGRATIONS], migrationFiles);
});
