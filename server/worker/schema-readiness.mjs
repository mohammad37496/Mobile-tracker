export const WORKER_SCHEMA_REQUIRED_RELATIONS = Object.freeze([
  'devicecontrol.schema_migrations',
  'devicecontrol.account_members',
  'devicecontrol.accounts',
  'devicecontrol.capability_grants',
  'devicecontrol.data_request_artifacts',
  'devicecontrol.data_request_jobs',
  'devicecontrol.data_requests',
  'devicecontrol.device_consent_receipts',
  'devicecontrol.device_credential_families',
  'devicecontrol.device_credentials',
  'devicecontrol.device_events',
  'devicecontrol.device_permission_states',
  'devicecontrol.device_snapshots',
  'devicecontrol.devices',
  'devicecontrol.enrollment_challenges',
  'devicecontrol.installed_app_records',
  'devicecontrol.installed_app_snapshots',
  'devicecontrol.location_samples',
  'devicecontrol.notification_app_allowlists',
  'devicecontrol.notification_metadata_events',
  'devicecontrol.rate_limit_buckets',
  'devicecontrol.security_audit_events',
  'devicecontrol.upload_intents',
  'devicecontrol.user_files',
  'devicecontrol.account_member_credentials',
]);

export const WORKER_SCHEMA_REQUIRED_MIGRATIONS = Object.freeze([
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

export async function isWorkerSchemaReady(repository) {
  const tableChecks = WORKER_SCHEMA_REQUIRED_RELATIONS
    .map((relation) => `to_regclass('${relation}') IS NOT NULL AS "${relation.split('.').at(-1)}"`)
    .join(', ');
  const tables = await repository.pool.query(`SELECT ${tableChecks}`);
  const tableState = tables.rows[0];
  if (!tableState || WORKER_SCHEMA_REQUIRED_RELATIONS.some((relation) => tableState[relation.split('.').at(-1)] !== true)) return false;
  const migrationChecks = WORKER_SCHEMA_REQUIRED_MIGRATIONS
    .map((version) => `EXISTS(SELECT 1 FROM devicecontrol.schema_migrations WHERE version='${version}')`)
    .join(' AND ');
  const latest = await repository.pool.query(`SELECT ${migrationChecks}
    AND to_regclass('devicecontrol.account_member_credentials') IS NOT NULL
    AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='devices' AND column_name='asset_code')
    AS latest_migration_applied`);
  return latest.rows[0]?.latest_migration_applied === true;
}

export async function checkWorkerReadiness(repository) {
  try {
    if (await isWorkerSchemaReady(repository)) return { ready: true, error: null };
    return { ready: false, error: 'schema_migrations_pending' };
  } catch {
    return { ready: false, error: 'database_unavailable' };
  }
}
