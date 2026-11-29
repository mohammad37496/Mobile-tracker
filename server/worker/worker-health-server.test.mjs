import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkerHealthServer } from './worker-health-server.mjs';
import { WORKER_SCHEMA_REQUIRED_RELATIONS, WORKER_SCHEMA_REQUIRED_MIGRATIONS } from './schema-readiness.mjs';
import { getMigrationManifest } from '../db/migrate.mjs';

const migrationManifest=await getMigrationManifest();

async function withHealthServer(t, repository) {
  const server = createWorkerHealthServer(repository);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${address.port}`;
}

function readyRepository({ missingRelation = null, databaseError = false, missingMigration = null, checksumMismatch = null } = {}) {
  let queryCount = 0;
  let missing = missingRelation;
  let missingVersion = missingMigration;
  let mismatchedVersion = checksumMismatch;
  return {
    setMissingRelation(relation) { missing = relation; queryCount = 0; },
    setMissingMigration(version) { missingVersion = version; queryCount = 0; },
    setChecksumMismatch(version) { mismatchedVersion = version; queryCount = 0; },
    pool: {
      async query(sql) {
        queryCount += 1;
        if (databaseError) throw new Error('database connection detail must not be exposed');
        if (queryCount === 1) return { rows: [{...Object.fromEntries(WORKER_SCHEMA_REQUIRED_RELATIONS.map((relation) => {
          const name = relation.split('.').at(-1);
          return [name, name !== missing];
        })),asset_code:true}] };
        return { rows: migrationManifest.filter(({version})=>version!==missingVersion).map((migration)=>({
          version:migration.version,
          checksum:migration.version===mismatchedVersion?'0'.repeat(64):migration.checksum,
        })) };
      },
    },
  };
}

test('worker health is live while readiness remains 503 until every required schema relation exists', async (t) => {
  const baseUrl = await withHealthServer(t, readyRepository({ missingRelation: 'data_request_artifacts' }));
  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  const readiness = await fetch(`${baseUrl}/readyz`);
  assert.equal(readiness.status, 503);
  assert.deepEqual(await readiness.json(), { status: 'not_ready', error: 'schema_migrations_pending' });
});

test('HTTP /readyz returns 503 when each required relation is individually missing', async (t) => {
  const repository = readyRepository();
  const baseUrl = await withHealthServer(t, repository);
  for (const relation of WORKER_SCHEMA_REQUIRED_RELATIONS) {
    repository.setMissingRelation(relation.split('.').at(-1));
    const response = await fetch(`${baseUrl}/readyz`);
    assert.equal(response.status, 503, `/readyz must fail when ${relation} is missing`);
    assert.deepEqual(await response.json(), { status: 'not_ready', error: 'schema_migrations_pending' });
  }
});

test('HTTP /readyz returns 503 when each required migration marker is individually missing', async (t) => {
  const repository = readyRepository();
  const baseUrl = await withHealthServer(t, repository);
  for (const migration of WORKER_SCHEMA_REQUIRED_MIGRATIONS) {
    repository.setMissingMigration(migration);
    const response = await fetch(`${baseUrl}/readyz`);
    assert.equal(response.status, 503, `/readyz must fail when ${migration} is missing`);
    assert.deepEqual(await response.json(), { status: 'not_ready', error: 'schema_migrations_pending' });
  }
});

test('HTTP /readyz returns 503 when an applied migration checksum differs from the checked-in source', async (t) => {
  const repository=readyRepository({checksumMismatch:WORKER_SCHEMA_REQUIRED_MIGRATIONS[0]});
  const baseUrl=await withHealthServer(t,repository);
  const response=await fetch(`${baseUrl}/readyz`);
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{status:'not_ready',error:'schema_migrations_pending'});
});

test('worker readiness returns 503 with a safe error when the database is unavailable', async (t) => {
  const baseUrl = await withHealthServer(t, readyRepository({ databaseError: true }));
  const response = await fetch(`${baseUrl}/readyz`);
  assert.equal(response.status, 503);
  const body = await response.text();
  assert.equal(body, '{"status":"not_ready","error":"database_unavailable"}');
  assert.equal(body.includes('database connection detail'), false);
});

test('worker readiness returns 200 only when all required relations and migration checksums match source', async (t) => {
  const baseUrl = await withHealthServer(t, readyRepository());
  const response = await fetch(`${baseUrl}/readyz`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ready' });
});

test('worker health endpoint returns 404 for unrelated routes', async (t) => {
  const baseUrl = await withHealthServer(t, readyRepository());
  const response = await fetch(`${baseUrl}/private`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'not_found' });
});
