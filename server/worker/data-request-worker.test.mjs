import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { waitForWorkerDelay } from './data-request-worker.mjs';
import { readFile, readdir } from 'node:fs/promises';
import { isWorkerSchemaReady, processOneDataRequest } from './data-request-worker.mjs';
import { checkWorkerReadiness, WORKER_SCHEMA_REQUIRED_RELATIONS, WORKER_SCHEMA_REQUIRED_MIGRATIONS } from './schema-readiness.mjs';
import { getMigrationManifest } from '../db/migrate.mjs';

const dataRequestRepositorySource = await readFile(new URL('../db/data-request-repository.mjs', import.meta.url), 'utf8');
const migrationRunnerSource = await readFile(new URL('../db/migrate.mjs', import.meta.url), 'utf8');
const memberCredentialsMigrationSource = await readFile(new URL('../db/migrations/0016_account_member_credentials.sql', import.meta.url), 'utf8');
const deviceAssetCodesMigrationSource = await readFile(new URL('../db/migrations/0017_device_asset_codes.sql', import.meta.url), 'utf8');
const notificationMetadataApprovalMigrationSource = await readFile(new URL('../db/migrations/0018_notification_metadata_approval_policy.sql', import.meta.url), 'utf8');
const migrationFiles = (await readdir(new URL('../db/migrations/', import.meta.url)))
  .filter((name) => /^\d+_[a-z0-9_-]+\.sql$/i.test(name))
  .sort();
const migrationManifest = await getMigrationManifest();

test('worker SIGTERM aborts long schema/database retry sleeps so cleanup can run before supervisor timeout', async () => {
  const controller = new AbortController();
  const waiting = waitForWorkerDelay(30_000, controller.signal);
  controller.abort();
  assert.equal(await waiting, false);
});

test('real worker child process handles SIGTERM during database retry sleep and exits cleanly', {
  skip: process.platform === 'win32' ? 'Node cannot deliver POSIX SIGTERM to child processes on Windows.' : false,
}, async (t) => {
  const workerEntry = fileURLToPath(new URL('./data-request-worker.mjs', import.meta.url));
  const serverDirectory = fileURLToPath(new URL('../', import.meta.url));
  const env = { ...process.env, WORKER_ID: 'sigterm-integration-test', WORKER_POLL_INTERVAL_MS: '30000' };
  delete env.DATABASE_URL;
  delete env.DATABASE_SSL;
  const child = spawn(process.execPath, [workerEntry], {
    cwd: serverDirectory,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let resolveRetrying;
  const retrying = new Promise((resolve) => { resolveRetrying = resolve; });
  const started = new Promise((resolve, reject) => {
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('Mobile Tracker background worker started: sigterm-integration-test')) resolve();
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
      if (stderr.includes('Worker database check failed')) resolveRetrying();
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => reject(new Error(`Worker exited before startup (${signal || code}). ${stderr}`)));
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });

  const withTimeout = async (promise, message) => {
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 5000); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  await withTimeout(started, 'Worker did not start within five seconds.');
  await withTimeout(retrying, 'Worker did not enter database retry backoff within five seconds.');

  const exited = once(child, 'exit');
  assert.equal(child.kill('SIGTERM'), true);
  const [code, signal] = await withTimeout(exited, 'Worker did not exit after SIGTERM.');
  assert.equal(code, 0, stderr);
  assert.equal(signal, null);
  assert.match(stderr, /Worker database check failed/);
});

function repositoryWithSchema({ missingRelation = null, missingMigration = null, checksumMismatch = null } = {}) {
  const queries = [];
  const tables = Object.fromEntries([
    ...WORKER_SCHEMA_REQUIRED_RELATIONS.map((relation) => [relation.split('.').at(-1), relation.split('.').at(-1) !== missingRelation]),
    ['asset_code', true],
  ]);
  const ledgerRows = migrationManifest.filter((migration) => migration.version !== missingMigration).map((migration) => ({
    version:migration.version,
    checksum:migration.version===checksumMismatch?'0'.repeat(64):migration.checksum,
  }));
  return {
    queries,
    ledgerRows,
    pool: {
      async query(sql) {
        queries.push(sql);
        if (queries.length === 1) {
          return { rows: [tables] };
        }
        return { rows: ledgerRows };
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
  const workerSql = `${dataRequestRepositorySource}\n${migrationRunnerSource}\n${memberCredentialsMigrationSource}\n${deviceAssetCodesMigrationSource}\n${notificationMetadataApprovalMigrationSource}`;
  const sqlRelations = [...new Set(
    [...workerSql.matchAll(/devicecontrol\.[a-z_][a-z0-9_]*/gi)].map(([relation]) => relation.toLowerCase()),
  )].sort();
  assert.deepEqual([...WORKER_SCHEMA_REQUIRED_RELATIONS].sort(), sqlRelations);
});

test('worker and API share the exact required migration marker inventory', () => {
  assert.deepEqual(WORKER_SCHEMA_REQUIRED_MIGRATIONS, migrationFiles, 'readiness must require every migration discovered by the migration runner');
  assert.deepEqual(WORKER_SCHEMA_REQUIRED_MIGRATIONS, [
    '0001_devicecontrol_schema.sql',
    '0002_durable_data_requests.sql',
    '0003_validate_relations_and_queue_state.sql',
    '0004_account_deletion_lock.sql',
    '0005_device_android_version.sql',
    '0006_rate_limit_expiry_index.sql',
    '0007_privacy_retention_indexes.sql',
    '0008_device_health_retention.sql',
    '0009_account_collection_pause.sql',
    '0010_upload_pause_generation_and_file_expiry.sql',
    '0011_device_snapshot_metadata.sql',
    '0012_device_sync_controls.sql',
    '0013_fcm_device_tokens.sql',
    '0014_notification_metadata_lifecycle.sql',
    '0015_device_privacy_notice_receipts.sql',
    '0016_account_member_credentials.sql',
    '0017_device_asset_codes.sql',
    '0018_notification_metadata_approval_policy.sql',
  ]);
});

test('worker stays paused when each required migration marker is individually missing', async () => {
  for (const migration of WORKER_SCHEMA_REQUIRED_MIGRATIONS) {
    const repository = repositoryWithSchema({ missingMigration: migration });
    assert.equal(await isWorkerSchemaReady(repository), false, `readiness must fail when ${migration} is missing`);
    assert.equal(repository.queries.length, 2);
    assert.match(repository.queries[1], /SELECT version, checksum FROM devicecontrol\.schema_migrations ORDER BY version/);
    assert.ok(!repository.ledgerRows.some((row) => row.version === migration));
  }
});

test('worker stays paused when an applied migration checksum differs from the checked-in source', async () => {
  const repository = repositoryWithSchema({ checksumMismatch:WORKER_SCHEMA_REQUIRED_MIGRATIONS[0] });
  assert.equal(await isWorkerSchemaReady(repository), false);
  assert.equal(repository.queries.length, 2);
});

test('worker becomes ready only when the exact migration ledger matches source versions and checksums', async () => {
  const repository = repositoryWithSchema();
  assert.equal(await isWorkerSchemaReady(repository), true);
  assert.equal(repository.queries.length, 2);
  assert.match(repository.queries[0], /account_member_credentials/);
  assert.match(repository.queries[0], /asset_code/);
  assert.match(repository.queries[1], /SELECT version, checksum FROM devicecontrol\.schema_migrations ORDER BY version/);
});

test('split-worker readiness reports pending schema and database errors instead of a false 200', async () => {
  assert.deepEqual(await checkWorkerReadiness(repositoryWithSchema({ missingMigration: WORKER_SCHEMA_REQUIRED_MIGRATIONS[0] })), {
    ready: false,
    error: 'schema_migrations_pending',
  });
  assert.deepEqual(await checkWorkerReadiness({ pool: { query: async () => { throw Object.assign(new Error('unavailable'), { code: 'ECONNREFUSED' }); } } }), {
    ready: false,
    error: 'database_unavailable',
  });
  assert.deepEqual(await checkWorkerReadiness(repositoryWithSchema()), { ready: true, error: null });
});

test('data-request worker passes the claimed lease duration through renew and completion', async () => {
  const leaseMs = 20;
  let claimOptions;
  let completionOptions;
  const renewals = [];
  const repository = {
    async claimDataRequestJob(options) {
      claimOptions = options;
      return { id: 'job-1', dataRequestId: 'request-1', accountId: 'account-1', type: 'export', workerId: 'worker-1', leaseMs };
    },
    async renewDataRequestJobLease(options) {
      renewals.push(options);
      return { status: 'renewed' };
    },
    async buildAccountExportSnapshot() { return { devices: [] }; },
    async completeExportJob(options) {
      completionOptions = options;
      await new Promise((resolve) => setTimeout(resolve, 25));
    },
  };

  assert.equal(await processOneDataRequest(repository, 'worker-1', new Date(), null, {
    leaseMs,
    leaseRenewalIntervalMs: 60000,
  }), true);
  assert.equal(claimOptions.leaseMs, leaseMs);
  assert.ok(renewals.length >= 1, 'short leases renew before their expiry even when the requested interval is longer');
  assert.ok(renewals.every((renewal) => renewal.leaseMs === leaseMs));
  assert.equal(completionOptions.leaseMs, leaseMs);
});
