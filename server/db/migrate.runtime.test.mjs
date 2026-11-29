import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { getMigrationManifest, isMigrationLedgerCurrent, runMigrations } from './migrate.mjs';

class PGliteMigrationPool {
  constructor(database, beforeQuery = () => {}) {
    this.database = database;
    this.beforeQuery = beforeQuery;
  }
  async connect() {
    return {
      query: async (sql, params = []) => {
        await this.beforeQuery(sql, params);
        if (/^\s*SELECT pg_advisory_(?:un)?lock\(/i.test(sql)) return { rows: [], rowCount: 1 };
        if (params.length === 0 && /;\s*\S/.test(sql)) {
          await this.database.exec(sql);
          return { rows: [], rowCount: 0 };
        }
        const result = await this.database.query(sql, params);
        return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
      },
      release() {},
    };
  }
  async query(sql, params = []) {
    const result = await this.database.query(sql, params);
    return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
  }
  async end() {}
}

async function fixture(t, migrations) {
  const database = new PGlite();
  const directory = await mkdtemp(join(tmpdir(), 'devicecontrol-migrations-'));
  t.after(async () => {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  });
  for (const [name, sql] of Object.entries(migrations)) await writeFile(join(directory, name), sql);
  return { database, directory, pool: new PGliteMigrationPool(database) };
}

test('runtime migration runner applies lexical order and skips checksum-stable ledger entries', async (t) => {
  const state = await fixture(t, {
    '0002_insert.sql': "BEGIN; INSERT INTO devicecontrol.order_log(value) VALUES ('second'); COMMIT;",
    '0001_create.sql': 'BEGIN; CREATE TABLE devicecontrol.order_log(position bigserial PRIMARY KEY, value text NOT NULL); INSERT INTO devicecontrol.order_log(value) VALUES (\'first\'); COMMIT;',
  });
  const output = [];
  await runMigrations({ ...state, write: (line) => output.push(line) });
  await runMigrations({ ...state, write: (line) => output.push(line) });
  const rows = await state.database.query('SELECT value FROM devicecontrol.order_log ORDER BY position');
  assert.deepEqual(rows.rows.map((row) => row.value), ['first', 'second']);
  const ledger = await state.database.query('SELECT version FROM devicecontrol.schema_migrations ORDER BY version');
  assert.deepEqual(ledger.rows.map((row) => row.version), ['0001_create.sql', '0002_insert.sql']);
  assert.equal(output.filter((line) => line.startsWith('Applied ')).length, 2);
});

test('runtime runner applies the checked-in migration set and skips all entries on repeat', async (t) => {
  const state = await fixture(t, {});
  const migrationsDirectory = fileURLToPath(new URL('./migrations', import.meta.url));
  const output = [];
  await runMigrations({ ...state, directory: migrationsDirectory, write: (line) => output.push(line) });
  await runMigrations({ ...state, directory: migrationsDirectory, write: (line) => output.push(line) });
  const ledger = await state.database.query('SELECT version FROM devicecontrol.schema_migrations ORDER BY version');
  assert.equal(ledger.rowCount, 18);
  assert.deepEqual(ledger.rows.map((row) => row.version), Array.from({ length: 18 }, (_, index) => `${String(index + 1).padStart(4, '0')}_${[
    'devicecontrol_schema', 'durable_data_requests', 'validate_relations_and_queue_state', 'account_deletion_lock',
    'device_android_version', 'rate_limit_expiry_index', 'privacy_retention_indexes', 'device_health_retention',
    'account_collection_pause', 'upload_pause_generation_and_file_expiry', 'device_snapshot_metadata',
    'device_sync_controls', 'fcm_device_tokens', 'notification_metadata_lifecycle',
    'device_privacy_notice_receipts', 'account_member_credentials', 'device_asset_codes', 'notification_metadata_approval_policy',
  ][index]}.sql`));
  assert.equal(output.filter((line) => line.startsWith('Applied ')).length, 18);
});

test('checksum drift fails closed before applying later migrations', async (t) => {
  const state = await fixture(t, { '0001_existing.sql': 'BEGIN; CREATE TABLE devicecontrol.existing(value text); COMMIT;' });
  await runMigrations(state);
  await writeFile(join(state.directory, '0001_existing.sql'), 'BEGIN; CREATE TABLE devicecontrol.existing(value integer); COMMIT;');
  await writeFile(join(state.directory, '0002_must_not_apply.sql'), 'BEGIN; CREATE TABLE devicecontrol.must_not_apply(value text); COMMIT;');
  await assert.rejects(runMigrations(state), /Applied migration checksum changed: 0001_existing\.sql/);
  const later = await state.database.query("SELECT to_regclass('devicecontrol.must_not_apply') AS relation");
  assert.equal(later.rows[0].relation, null);
  const ledger = await state.database.query('SELECT count(*)::int AS count FROM devicecontrol.schema_migrations');
  assert.equal(ledger.rows[0].count, 1);
});

test('readiness requires an exact migration version and checksum match with no extra ledger entries', async (t) => {
  const state = await fixture(t, {
    '0001_existing.sql': 'BEGIN; CREATE TABLE devicecontrol.existing(value text); COMMIT;',
    '0002_next.sql': 'BEGIN; ALTER TABLE devicecontrol.existing ADD COLUMN next_value text; COMMIT;',
  });
  await runMigrations(state);
  const manifest = await getMigrationManifest(state.directory);
  assert.equal(await isMigrationLedgerCurrent(state.pool, manifest), true);

  await state.database.query("UPDATE devicecontrol.schema_migrations SET checksum=repeat('0',64) WHERE version='0001_existing.sql'");
  assert.equal(await isMigrationLedgerCurrent(state.pool, manifest), false, 'checksum drift must keep readiness false');

  await state.database.query("UPDATE devicecontrol.schema_migrations SET checksum=$1 WHERE version='0001_existing.sql'", [manifest[0].checksum]);
  await state.database.query("INSERT INTO devicecontrol.schema_migrations(version,checksum) VALUES('9999_unknown.sql',repeat('0',64))");
  assert.equal(await isMigrationLedgerCurrent(state.pool, manifest), false, 'an extra ledger version must keep readiness false');
});

test('migration runner rejects unknown ledger versions instead of reporting migrations current', async (t) => {
  const state = await fixture(t, { '0001_existing.sql': 'BEGIN; CREATE TABLE devicecontrol.existing(value text); COMMIT;' });
  await runMigrations(state);
  await state.database.query("INSERT INTO devicecontrol.schema_migrations(version,checksum) VALUES('9999_unknown.sql',repeat('0',64))");
  await assert.rejects(runMigrations(state), /Unknown applied migration in ledger: 9999_unknown\.sql/);
});

test('runner recovers when SQL commits but ledger insertion fails', async (t) => {
  const state = await fixture(t, {
    '0001_retry_safe.sql': "BEGIN; CREATE TABLE IF NOT EXISTS devicecontrol.retry_rows(value text PRIMARY KEY); INSERT INTO devicecontrol.retry_rows(value) VALUES ('once') ON CONFLICT DO NOTHING; COMMIT;",
  });
  let failLedgerOnce = true;
  const pool = new PGliteMigrationPool(state.database, (sql, params) => {
    if (failLedgerOnce && /INSERT INTO devicecontrol\.schema_migrations/i.test(sql) && params[0] === '0001_retry_safe.sql') {
      failLedgerOnce = false;
      throw new Error('simulated ledger write failure');
    }
  });
  await assert.rejects(runMigrations({ ...state, pool }), /simulated ledger write failure/);
  assert.equal((await state.database.query('SELECT count(*)::int AS count FROM devicecontrol.retry_rows')).rows[0].count, 1);
  assert.equal((await state.database.query('SELECT count(*)::int AS count FROM devicecontrol.schema_migrations')).rows[0].count, 0);
  await runMigrations(state);
  assert.equal((await state.database.query('SELECT count(*)::int AS count FROM devicecontrol.retry_rows')).rows[0].count, 1);
  assert.equal((await state.database.query('SELECT count(*)::int AS count FROM devicecontrol.schema_migrations')).rows[0].count, 1);
});

test('failed transactional migration rolls back DDL and releases the connection for recovery', async (t) => {
  const state = await fixture(t, {
    '0001_broken.sql': 'BEGIN; CREATE TABLE devicecontrol.must_rollback(value text); SELECT 1 / 0; COMMIT;',
  });
  await assert.rejects(runMigrations(state));
  const absent = await state.database.query("SELECT to_regclass('devicecontrol.must_rollback') AS relation");
  assert.equal(absent.rows[0].relation, null);
  await writeFile(join(state.directory, '0001_broken.sql'), 'BEGIN; CREATE TABLE devicecontrol.must_rollback(value text); COMMIT;');
  await runMigrations(state);
  const present = await state.database.query("SELECT to_regclass('devicecontrol.must_rollback') AS relation");
  assert.equal(present.rows[0].relation, 'devicecontrol.must_rollback');
  assert.equal((await state.database.query('SELECT count(*)::int AS count FROM devicecontrol.schema_migrations')).rows[0].count, 1);
});
