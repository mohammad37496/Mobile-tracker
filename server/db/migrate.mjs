import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getDatabasePool } from './pool.mjs';

const directory = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
let defaultMigrationManifestPromise;

async function readMigrationManifest(migrationsDirectory) {
  const files = (await readdir(migrationsDirectory)).filter((name) => /^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort();
  return Object.freeze(await Promise.all(files.map(async (version) => {
    const sql = await readFile(join(migrationsDirectory, version), 'utf8');
    return Object.freeze({ version, sql, checksum: createHash('sha256').update(sql).digest('hex') });
  })));
}

export function getMigrationManifest(migrationsDirectory = directory) {
  if (migrationsDirectory !== directory) return readMigrationManifest(migrationsDirectory);
  defaultMigrationManifestPromise ??= readMigrationManifest(directory);
  return defaultMigrationManifestPromise;
}

export async function isMigrationLedgerCurrent(pool, manifest = undefined) {
  const expected = manifest ?? await getMigrationManifest();
  const { rows } = await pool.query('SELECT version, checksum FROM devicecontrol.schema_migrations ORDER BY version');
  return rows.length === expected.length && expected.every((migration, index) =>
    rows[index]?.version === migration.version && String(rows[index]?.checksum ?? '').trim() === migration.checksum);
}

export async function runMigrations({ pool, directory: migrationsDirectory = directory, write = (line) => process.stdout.write(line) }) {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [741902611]);
    await client.query('CREATE SCHEMA IF NOT EXISTS devicecontrol');
    await client.query('CREATE TABLE IF NOT EXISTS devicecontrol.schema_migrations (version text PRIMARY KEY, checksum char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const migrations = await getMigrationManifest(migrationsDirectory);
    const knownVersions = new Set(migrations.map((migration) => migration.version));
    const ledger = await client.query('SELECT version FROM devicecontrol.schema_migrations ORDER BY version');
    const unknownVersion = ledger.rows.find((row) => !knownVersions.has(row.version));
    if (unknownVersion) throw new Error(`Unknown applied migration in ledger: ${unknownVersion.version}`);
    for (const { version, sql, checksum } of migrations) {
      const prior = await client.query('SELECT checksum FROM devicecontrol.schema_migrations WHERE version=$1', [version]);
      if (prior.rowCount) {
        if (prior.rows[0].checksum.trim() !== checksum) throw new Error(`Applied migration checksum changed: ${version}`);
        continue;
      }
      try {
        await client.query(sql);
      } catch (error) {
        // Migration files own their BEGIN/COMMIT. Clear an aborted transaction
        // before returning this client to the pool after a failed script.
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
      }
      await client.query('INSERT INTO devicecontrol.schema_migrations(version,checksum) VALUES($1,$2)', [version, checksum]);
      write(`Applied ${version}\n`);
    }
    write(`Migrations current (${migrations.length} files).\n`);
  } finally {
    try { await client.query('SELECT pg_advisory_unlock($1)', [741902611]); } catch {}
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await runMigrations({ pool: getDatabasePool() });
}
