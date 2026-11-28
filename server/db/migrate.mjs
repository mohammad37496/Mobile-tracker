import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getDatabasePool } from './pool.mjs';

const directory = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

export async function runMigrations({ pool, directory: migrationsDirectory = directory, write = (line) => process.stdout.write(line) }) {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [741902611]);
    await client.query('CREATE SCHEMA IF NOT EXISTS devicecontrol');
    await client.query('CREATE TABLE IF NOT EXISTS devicecontrol.schema_migrations (version text PRIMARY KEY, checksum char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const files = (await readdir(migrationsDirectory)).filter((name) => /^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort();
    for (const name of files) {
      const sql = await readFile(join(migrationsDirectory, name), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const prior = await client.query('SELECT checksum FROM devicecontrol.schema_migrations WHERE version=$1', [name]);
      if (prior.rowCount) {
        if (prior.rows[0].checksum.trim() !== checksum) throw new Error(`Applied migration checksum changed: ${name}`);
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
      await client.query('INSERT INTO devicecontrol.schema_migrations(version,checksum) VALUES($1,$2)', [name, checksum]);
      write(`Applied ${name}\n`);
    }
    write(`Migrations current (${files.length} files).\n`);
  } finally {
    try { await client.query('SELECT pg_advisory_unlock($1)', [741902611]); } catch {}
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await runMigrations({ pool: getDatabasePool() });
}
