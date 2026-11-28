import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const migrationUrl=new URL('./migrations/0001_devicecontrol_schema.sql',import.meta.url);
const sql=await readFile(fileURLToPath(migrationUrl),'utf8');
const jobsSql=await readFile(fileURLToPath(new URL('./migrations/0002_durable_data_requests.sql',import.meta.url)),'utf8');
const validationSql=await readFile(fileURLToPath(new URL('./migrations/0003_validate_relations_and_queue_state.sql',import.meta.url)),'utf8');
const deletionLockSql=await readFile(fileURLToPath(new URL('./migrations/0004_account_deletion_lock.sql',import.meta.url)),'utf8');
const deviceAndroidVersionSql=await readFile(fileURLToPath(new URL('./migrations/0005_device_android_version.sql',import.meta.url)),'utf8');
const rateLimitExpirySql=await readFile(fileURLToPath(new URL('./migrations/0006_rate_limit_expiry_index.sql',import.meta.url)),'utf8');
const privacyRetentionSql=await readFile(fileURLToPath(new URL('./migrations/0007_privacy_retention_indexes.sql',import.meta.url)),'utf8');
const deviceHealthRetentionSql=await readFile(fileURLToPath(new URL('./migrations/0008_device_health_retention.sql',import.meta.url)),'utf8');
const accountCollectionPauseSql=await readFile(fileURLToPath(new URL('./migrations/0009_account_collection_pause.sql',import.meta.url)),'utf8');
const uploadPauseGenerationSql=await readFile(fileURLToPath(new URL('./migrations/0010_upload_pause_generation_and_file_expiry.sql',import.meta.url)),'utf8');
const deviceSnapshotMetadataSql=await readFile(fileURLToPath(new URL('./migrations/0011_device_snapshot_metadata.sql',import.meta.url)),'utf8');
const deviceSyncControlsSql=await readFile(fileURLToPath(new URL('./migrations/0012_device_sync_controls.sql',import.meta.url)),'utf8');
const firebasePushTokensSql=await readFile(fileURLToPath(new URL('./migrations/0013_fcm_device_tokens.sql',import.meta.url)),'utf8');
const notificationLifecycleSql=await readFile(fileURLToPath(new URL('./migrations/0014_notification_metadata_lifecycle.sql',import.meta.url)),'utf8');
const devicePrivacyNoticeSql=await readFile(fileURLToPath(new URL('./migrations/0015_device_privacy_notice_receipts.sql',import.meta.url)),'utf8');
const accountMemberCredentialsSql=await readFile(fileURLToPath(new URL('./migrations/0016_account_member_credentials.sql',import.meta.url)),'utf8');
const deviceAssetCodesSql=await readFile(fileURLToPath(new URL('./migrations/0017_device_asset_codes.sql',import.meta.url)),'utf8');
const notificationMetadataApprovalSql=await readFile(fileURLToPath(new URL('./migrations/0018_notification_metadata_approval_policy.sql',import.meta.url)),'utf8');
const jobsRepository=await readFile(fileURLToPath(new URL('./data-request-repository.mjs',import.meta.url)),'utf8');
const migrationRunner=await readFile(fileURLToPath(new URL('./migrate.mjs',import.meta.url)),'utf8');

test('initial PostgreSQL migration is additive and isolated to devicecontrol',()=>{
  assert.match(sql,/CREATE SCHEMA IF NOT EXISTS devicecontrol/i);
  assert.match(sql,/SET LOCAL search_path TO devicecontrol, public/i);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS devices/i);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS device_credentials/i);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS device_events/i);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS location_samples/i);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS user_files/i);
  assert.doesNotMatch(sql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b/i);
  assert.doesNotMatch(sql,/\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(sql,/^BEGIN;/i);
  assert.match(sql,/COMMIT;\s*$/i);
});

test('durable data-request migration adds queue, expiring exports and tenant constraints without destructive DDL',()=>{
  assert.match(jobsSql,/CREATE TABLE IF NOT EXISTS devicecontrol\.data_request_jobs/i);
  assert.match(jobsRepository,/FOR UPDATE SKIP LOCKED/i);
  assert.match(jobsSql,/CREATE TABLE IF NOT EXISTS devicecontrol\.data_request_artifacts/i);
  assert.match(jobsSql,/data_requests_one_active_type_idx/i);
  assert.match(jobsSql,/NOT VALID/i);
  assert.doesNotMatch(jobsSql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(jobsSql,/^BEGIN;/i);
  assert.match(jobsSql,/COMMIT;\s*$/i);
});

test('constraint validation migration validates tenant foreign keys and worker state invariants',()=>{
  assert.match(validationSql,/VALIDATE CONSTRAINT data_request_jobs_request_account_fk/i);
  assert.match(validationSql,/VALIDATE CONSTRAINT user_files_device_account_fk/i);
  assert.match(validationSql,/data_request_jobs_lease_state_ck/i);
  assert.match(validationSql,/data_request_jobs_completion_state_ck/i);
  assert.match(validationSql,/data_request_artifacts_expiry_ck/i);
  assert.doesNotMatch(validationSql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
});

test('account deletion lock migration is additive and indexed',()=>{
  assert.match(deletionLockSql,/ADD COLUMN IF NOT EXISTS deletion_requested_at/i);
  assert.match(deletionLockSql,/accounts_deletion_requested_idx/i);
  assert.doesNotMatch(deletionLockSql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
});

test('device Android version migration preserves existing rows and validates the bounded value',()=>{
  assert.match(deviceAndroidVersionSql,/ADD COLUMN IF NOT EXISTS android_version text/i);
  assert.match(deviceAndroidVersionSql,/length\(android_version\) <= 40/i);
  assert.match(deviceAndroidVersionSql,/VALIDATE CONSTRAINT devices_android_version_length_ck/i);
  assert.doesNotMatch(deviceAndroidVersionSql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(deviceAndroidVersionSql,/^BEGIN;/i);
  assert.match(deviceAndroidVersionSql,/COMMIT;\s*$/i);
});

test('rate-limit expiry migration adds an index for bounded maintenance cleanup',()=>{
  assert.match(rateLimitExpirySql,/CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx/i);
  assert.match(rateLimitExpirySql,/ON devicecontrol\.rate_limit_buckets\(expires_at\)/i);
  assert.doesNotMatch(rateLimitExpirySql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(rateLimitExpirySql,/^BEGIN;/i);
  assert.match(rateLimitExpirySql,/COMMIT;\s*$/i);
});

test('privacy-retention migration adds indexed server-received timestamps and upload-intent expiry',()=>{
  assert.match(privacyRetentionSql,/upload_intents_expiry_idx/i);
  assert.match(privacyRetentionSql,/data_requests_account_requested_idx/i);
  assert.match(privacyRetentionSql,/location_samples_received_at_idx/i);
  assert.match(privacyRetentionSql,/notification_metadata_received_at_idx/i);
  assert.match(privacyRetentionSql,/installed_app_snapshots_received_at_idx/i);
  assert.doesNotMatch(privacyRetentionSql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(privacyRetentionSql,/^BEGIN;/i);
  assert.match(privacyRetentionSql,/COMMIT;\s*$/i);
});

test('device-health retention migration records server receive time and indexes event cleanup',()=>{
  assert.match(deviceHealthRetentionSql,/ADD COLUMN IF NOT EXISTS received_at timestamptz NOT NULL DEFAULT now\(\)/i);
  assert.match(deviceHealthRetentionSql,/device_snapshots_received_at_idx/i);
  assert.match(deviceHealthRetentionSql,/device_events_received_at_idx/i);
  assert.doesNotMatch(deviceHealthRetentionSql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(deviceHealthRetentionSql,/^BEGIN;/i);
  assert.match(deviceHealthRetentionSql,/COMMIT;\s*$/i);
});

test('account collection pause migration adds versioned fail-closed account state',()=>{
  assert.match(accountCollectionPauseSql,/collection_paused_at timestamptz/i);
  assert.match(accountCollectionPauseSql,/collection_pause_updated_at timestamptz NOT NULL DEFAULT now\(\)/i);
  assert.match(accountCollectionPauseSql,/collection_pause_version integer NOT NULL DEFAULT 0 CHECK \(collection_pause_version >= 0\)/i);
  assert.match(accountCollectionPauseSql,/collection_pause_actor_id text/i);
  assert.doesNotMatch(accountCollectionPauseSql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(accountCollectionPauseSql,/^BEGIN;/i);
  assert.match(accountCollectionPauseSql,/COMMIT;\s*$/i);
});

test('upload expiry and pause-generation migration preserves signed URL safety and invalidates pre-pause intents',()=>{
  assert.match(uploadPauseGenerationSql,/ADD COLUMN IF NOT EXISTS collection_pause_version integer NOT NULL DEFAULT 0\s+CHECK \(collection_pause_version >= 0\)/i);
  assert.match(uploadPauseGenerationSql,/ADD COLUMN IF NOT EXISTS upload_url_expires_at timestamptz/i);
  assert.match(uploadPauseGenerationSql,/GREATEST\(a\.collection_pause_version - 1, 0\)/i);
  assert.match(uploadPauseGenerationSql,/i\.consumed_at IS NOT NULL/i);
  assert.match(uploadPauseGenerationSql,/user_files_upload_url_expiry_idx/i);
  assert.doesNotMatch(uploadPauseGenerationSql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(uploadPauseGenerationSql,/^BEGIN;/i);
  assert.match(uploadPauseGenerationSql,/COMMIT;\s*$/i);
});

test('device snapshot metadata migration adds nullable bounded history fields without backfilling',()=>{
  for(const column of ['manufacturer','model','android_version','android_sdk','app_version'])assert.match(deviceSnapshotMetadataSql,new RegExp(`ADD COLUMN IF NOT EXISTS ${column} (?:text|integer)`,'i'));
  assert.match(deviceSnapshotMetadataSql,/manufacturer IS NULL OR \(length\(manufacturer\) BETWEEN 1 AND 80/i);
  assert.match(deviceSnapshotMetadataSql,/model IS NULL OR \(length\(model\) BETWEEN 1 AND 120/i);
  assert.match(deviceSnapshotMetadataSql,/android_version IS NULL OR \(length\(android_version\) BETWEEN 1 AND 40/i);
  assert.match(deviceSnapshotMetadataSql,/android_sdk IS NULL OR android_sdk BETWEEN 26 AND 100/i);
  assert.match(deviceSnapshotMetadataSql,/app_version IS NULL OR \(length\(app_version\) BETWEEN 1 AND 40/i);
  assert.doesNotMatch(deviceSnapshotMetadataSql,/\bUPDATE\s+devicecontrol\.device_snapshots\b|\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(deviceSnapshotMetadataSql,/NOT VALID/i);
  assert.match(deviceSnapshotMetadataSql,/VALIDATE CONSTRAINT/i);
  assert.match(deviceSnapshotMetadataSql,/^BEGIN;/i);
  assert.match(deviceSnapshotMetadataSql,/COMMIT;\s*$/i);
});

test('device sync controls migration adds only supported intervals and a durable manual-sync request marker',()=>{
  assert.match(deviceSyncControlsSql,/ADD COLUMN IF NOT EXISTS sync_interval_minutes integer NOT NULL DEFAULT 15/i);
  assert.match(deviceSyncControlsSql,/ADD COLUMN IF NOT EXISTS sync_requested_at timestamptz/i);
  assert.match(deviceSyncControlsSql,/CHECK \(sync_interval_minutes IN \(15,30,60\)\)/i);
  assert.match(deviceSyncControlsSql,/VALIDATE CONSTRAINT devices_sync_interval_minutes_ck/i);
  assert.doesNotMatch(deviceSyncControlsSql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(deviceSyncControlsSql,/^BEGIN;/i);
  assert.match(deviceSyncControlsSql,/COMMIT;\s*$/i);
});

test('Firebase push token migration stores only encrypted token material with tenant ownership and no destructive DDL',()=>{
  assert.match(firebasePushTokensSql,/CREATE TABLE IF NOT EXISTS devicecontrol\.device_push_tokens/i);
  assert.match(firebasePushTokensSql,/token_ciphertext text NOT NULL/i);
  assert.match(firebasePushTokensSql,/token_iv text NOT NULL/i);
  assert.match(firebasePushTokensSql,/token_auth_tag text NOT NULL/i);
  assert.match(firebasePushTokensSql,/REFERENCES devicecontrol\.devices\(id\) ON DELETE CASCADE/i);
  assert.match(firebasePushTokensSql,/device_push_tokens_account_idx/i);
  assert.doesNotMatch(firebasePushTokensSql,/\bDROP\s+(SCHEMA|TABLE|INDEX)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(firebasePushTokensSql,/^BEGIN;/i);
  assert.match(firebasePushTokensSql,/COMMIT;\s*$/i);
});

test('notification lifecycle migration extends the existing metadata table without creating a parallel store',()=>{
  assert.match(notificationLifecycleSql,/ALTER TABLE devicecontrol\.notification_metadata_events/i);
  assert.match(notificationLifecycleSql,/ADD COLUMN IF NOT EXISTS app_label/i);
  assert.match(notificationLifecycleSql,/ADD COLUMN IF NOT EXISTS notification_key_hash/i);
  assert.match(notificationLifecycleSql,/ADD COLUMN IF NOT EXISTS status/i);
  assert.match(notificationLifecycleSql,/notification_metadata_key_idx/i);
  assert.match(notificationLifecycleSql,/notification_metadata_package_time_idx/i);
  assert.doesNotMatch(notificationLifecycleSql,/CREATE TABLE|DROP\s+(SCHEMA|TABLE|INDEX)|TRUNCATE|DELETE\s+FROM/i);
  assert.match(notificationLifecycleSql,/^BEGIN;/i);
  assert.match(notificationLifecycleSql,/COMMIT;\s*$/i);
});

test('device privacy notice migration adds nullable paired receipt fields to existing devices',()=>{
  assert.match(devicePrivacyNoticeSql,/ALTER TABLE devicecontrol\.devices/i);
  assert.match(devicePrivacyNoticeSql,/ADD COLUMN IF NOT EXISTS privacy_notice_version text/i);
  assert.match(devicePrivacyNoticeSql,/ADD COLUMN IF NOT EXISTS privacy_notice_accepted_at timestamptz/i);
  assert.match(devicePrivacyNoticeSql,/devices_privacy_notice_receipt_pair_ck/i);
  assert.match(devicePrivacyNoticeSql,/length\(privacy_notice_version\) BETWEEN 1 AND 32/i);
  assert.doesNotMatch(devicePrivacyNoticeSql,/CREATE TABLE|DROP\s+(SCHEMA|TABLE|INDEX)|TRUNCATE|DELETE\s+FROM/i);
  assert.match(devicePrivacyNoticeSql,/^BEGIN;/i);
  assert.match(devicePrivacyNoticeSql,/COMMIT;\s*$/i);
});

test('account member credentials migration adds only hashed admin/reader credentials linked to existing memberships',()=>{
  assert.match(accountMemberCredentialsSql,/CREATE TABLE IF NOT EXISTS devicecontrol\.account_member_credentials/i);
  assert.match(accountMemberCredentialsSql,/FOREIGN KEY\(account_id,user_id,role\)\s+REFERENCES devicecontrol\.account_members\(account_id,user_id,role\)/i);
  assert.match(accountMemberCredentialsSql,/ON UPDATE CASCADE ON DELETE CASCADE/i);
  assert.match(accountMemberCredentialsSql,/role IN \('admin','reader'\)/i);
  assert.match(accountMemberCredentialsSql,/password_hash LIKE 'scrypt\$%'/i);
  assert.match(accountMemberCredentialsSql,/UNIQUE INDEX IF NOT EXISTS account_member_credentials_username_uq/i);
  assert.doesNotMatch(accountMemberCredentialsSql,/DROP\s+(SCHEMA|TABLE|INDEX)|TRUNCATE|DELETE\s+FROM|password\s+text/i);
  assert.match(accountMemberCredentialsSql,/^BEGIN;/i);
  assert.match(accountMemberCredentialsSql,/COMMIT;\s*$/i);
});

test('device asset-code migration adds a bounded unique per-account code without storing employee identity',()=>{
  assert.match(deviceAssetCodesSql,/ADD COLUMN IF NOT EXISTS asset_code varchar\(32\)/i);
  assert.match(deviceAssetCodesSql,/devices_asset_code_format_ck/i);
  assert.match(deviceAssetCodesSql,/devices_account_asset_code_uq/i);
  assert.match(deviceAssetCodesSql,/upper|asset_code/i);
  assert.doesNotMatch(deviceAssetCodesSql,/DROP\s+(SCHEMA|TABLE|INDEX)|TRUNCATE|DELETE\s+FROM/i);
  assert.match(deviceAssetCodesSql,/^BEGIN;/i);
  assert.match(deviceAssetCodesSql,/COMMIT;\s*$/i);
});

test('notification approval-policy migration changes only the allowlist disclosure default and preserves old receipts as stale',()=>{
  assert.match(notificationMetadataApprovalSql,/ALTER TABLE devicecontrol\.notification_app_allowlists/i);
  assert.match(notificationMetadataApprovalSql,/ALTER COLUMN grant_version SET DEFAULT 'notification-metadata-v2'/i);
  assert.doesNotMatch(notificationMetadataApprovalSql,/\bUPDATE\b|\bDELETE\b|\bDROP\b|\bTRUNCATE\b/i);
  assert.match(notificationMetadataApprovalSql,/^BEGIN;/i);
  assert.match(notificationMetadataApprovalSql,/COMMIT;\s*$/i);
});

test('migration runner serializes migrations, applies lexical filename order and rejects checksum drift',()=>{
  assert.match(migrationRunner,/pg_advisory_lock\(\$1\)/);
  assert.match(migrationRunner,/\.filter\(\(name\) =>/);
  assert.match(migrationRunner,/\.sort\(\);/);
  assert.match(migrationRunner,/\/\^\\d\+_\[a-z0-9_-\]\+\\\.sql\$\/i/);
  assert.match(migrationRunner,/createHash\('sha256'\)\.update\(sql\)\.digest\('hex'\)/);
  assert.match(migrationRunner,/prior\.rows\[0\]\.checksum\.trim\(\) !== checksum/);
  assert.match(migrationRunner,/Applied migration checksum changed:/);
  assert.match(migrationRunner,/await client\.query\(sql\);[\s\S]*?INSERT INTO devicecontrol\.schema_migrations\(version,checksum\)/);
});

test('all production persistence tables are schema-qualified by migration namespace',()=>{
  const tables=[...sql.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z0-9_.]+)/gi)].map(m=>m[1]);
  assert.ok(tables.length>=20);
  assert.ok(tables.every(name=>name.startsWith('devicecontrol.')||!name.includes('.')));
  assert.ok(tables.includes('schema_migrations'));
});
