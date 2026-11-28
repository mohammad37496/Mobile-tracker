import { getDatabasePool, closeDatabasePool } from '../db/pool.mjs';

try {
  const result = await getDatabasePool().query(`
    SELECT current_setting('server_version') AS server_version,
           (to_regnamespace('devicecontrol') IS NOT NULL) AS devicecontrol_schema_exists
  `);
  const database = result.rows[0];
  console.log('PostgreSQL connection successful.');
  console.log(`Server version: ${database.server_version}`);
  console.log(`Mobile Tracker schema (devicecontrol) exists: ${database.devicecontrol_schema_exists}`);
} catch (error) {
  console.error(`PostgreSQL connection failed (${error.code ?? 'unknown'}). Detailed connection diagnostics are intentionally suppressed.`);
  process.exitCode = 1;
} finally {
  await closeDatabasePool();
}
