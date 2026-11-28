BEGIN;

CREATE SCHEMA IF NOT EXISTS devicecontrol;
SET LOCAL search_path TO devicecontrol, public;

CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE TABLE IF NOT EXISTS account_members (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  user_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','admin','reader')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id,user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS account_one_owner_idx ON account_members(account_id) WHERE role='owner';

CREATE TABLE IF NOT EXISTS devices (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  installation_id uuid NOT NULL,
  label text NOT NULL DEFAULT '', manufacturer text, model text, android_sdk integer,
  app_version text, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','deleted')),
  credential_generation integer NOT NULL DEFAULT 1 CHECK (credential_generation > 0),
  last_event_sequence bigint NOT NULL DEFAULT 0,
  last_heartbeat_sequence bigint NOT NULL DEFAULT 0,
  last_notification_sequence bigint NOT NULL DEFAULT 0,
  last_location_sequence bigint NOT NULL DEFAULT 0,
  last_installed_apps_sequence bigint NOT NULL DEFAULT 0,
  last_seen_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
  UNIQUE(account_id,installation_id), UNIQUE(id,account_id)
);
CREATE INDEX IF NOT EXISTS devices_account_created_idx ON devices(account_id,created_at DESC);

CREATE TABLE IF NOT EXISTS enrollment_challenges (
  id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  label text NOT NULL DEFAULT '', challenge_hash char(64) NOT NULL UNIQUE, approval_code_verifier char(64) NOT NULL,
  expires_at timestamptz NOT NULL, consumed_at timestamptz, attempt_count integer NOT NULL DEFAULT 0,
  attempt_limit integer NOT NULL DEFAULT 5, locked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enrollment_expiry_idx ON enrollment_challenges(expires_at);

CREATE TABLE IF NOT EXISTS device_credential_families (
  id uuid PRIMARY KEY, device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  generation integer NOT NULL, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS device_one_active_credential_family_idx ON device_credential_families(device_id) WHERE status='active';
CREATE TABLE IF NOT EXISTS device_credentials (
  id uuid PRIMARY KEY, family_id uuid NOT NULL REFERENCES device_credential_families(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT, generation integer NOT NULL,
  access_token_hash char(64) NOT NULL UNIQUE, refresh_token_hash char(64) NOT NULL UNIQUE,
  access_expires_at timestamptz NOT NULL, refresh_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL, rotated_at timestamptz, revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS device_credentials_family_idx ON device_credentials(family_id);

CREATE TABLE IF NOT EXISTS capability_grants (
  id uuid PRIMARY KEY, device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  capability text NOT NULL CHECK (capability IN ('device_health','installed_app_inventory','location','selected_notification_metadata','user_selected_files')),
  enabled boolean NOT NULL, version integer NOT NULL DEFAULT 1, grant_version text NOT NULL,
  granted_by_user_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
  UNIQUE(device_id,capability)
);
CREATE TABLE IF NOT EXISTS device_consent_receipts (
  device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  capability text NOT NULL CHECK (capability IN ('device_health','installed_app_inventory','location','selected_notification_metadata','user_selected_files')),
  consent_version text NOT NULL, enabled boolean NOT NULL, state_version integer NOT NULL,
  os_permission_state text NOT NULL CHECK (os_permission_state IN ('granted','denied','not_required','unknown')),
  user_action_at timestamptz NOT NULL, received_at timestamptz NOT NULL,
  PRIMARY KEY(device_id,capability)
);
CREATE TABLE IF NOT EXISTS device_permission_states (
  device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT, permission_key text NOT NULL,
  state text NOT NULL, observed_at timestamptz NOT NULL, PRIMARY KEY(device_id,permission_key)
);
CREATE TABLE IF NOT EXISTS device_snapshots (
  id uuid PRIMARY KEY, device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL, sequence bigint NOT NULL,
  observed_at timestamptz NOT NULL, battery_percent smallint CHECK (battery_percent BETWEEN 0 AND 100),
  charging boolean, network_transport text, app_health text,
  UNIQUE(device_id,request_id), UNIQUE(device_id,sequence)
);
CREATE INDEX IF NOT EXISTS device_snapshots_device_time_idx ON device_snapshots(device_id,observed_at DESC);
CREATE TABLE IF NOT EXISTS installed_app_snapshots (
  id uuid PRIMARY KEY, device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  sequence bigint NOT NULL, captured_at timestamptz NOT NULL, received_at timestamptz NOT NULL,
  UNIQUE(device_id,sequence), UNIQUE(id,device_id)
);
CREATE TABLE IF NOT EXISTS installed_app_records (
  snapshot_id uuid NOT NULL REFERENCES installed_app_snapshots(id) ON DELETE CASCADE,
  package_name text NOT NULL, label text, version_name text, version_code bigint, system_app boolean NOT NULL,
  PRIMARY KEY(snapshot_id,package_name)
);
CREATE TABLE IF NOT EXISTS location_samples (
  id uuid PRIMARY KEY, device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  event_id uuid NOT NULL, sequence bigint NOT NULL, latitude double precision NOT NULL CHECK(latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK(longitude BETWEEN -180 AND 180),
  accuracy_m double precision NOT NULL CHECK(accuracy_m BETWEEN 0 AND 100000),
  observed_at timestamptz NOT NULL, received_at timestamptz NOT NULL, UNIQUE(device_id,event_id), UNIQUE(device_id,sequence)
);
CREATE TABLE IF NOT EXISTS notification_app_allowlists (
  device_id uuid PRIMARY KEY REFERENCES devices(id) ON DELETE RESTRICT,
  packages jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(packages)='array'),
  version integer NOT NULL DEFAULT 0, grant_version text NOT NULL DEFAULT 'notification-metadata-v1',
  updated_by_user_id text, updated_at timestamptz
);
CREATE TABLE IF NOT EXISTS notification_metadata_events (
  id uuid PRIMARY KEY, device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  event_id uuid NOT NULL, sequence bigint NOT NULL, package_name text NOT NULL,
  category text NOT NULL CHECK(category IN ('message','social','system','promotion','other','unknown')),
  posted_at timestamptz NOT NULL, received_at timestamptz NOT NULL,
  UNIQUE(device_id,event_id), UNIQUE(device_id,sequence)
);
CREATE TABLE IF NOT EXISTS upload_intents (
  id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  capability_grant_id uuid NOT NULL REFERENCES capability_grants(id) ON DELETE RESTRICT,
  expected_grant_version integer NOT NULL, expected_consent_version text NOT NULL,
  object_key text NOT NULL UNIQUE, method text NOT NULL CHECK(method='PUT'),
  expected_size bigint NOT NULL CHECK(expected_size BETWEEN 1 AND 52428800), expected_mime text NOT NULL,
  expected_sha256 char(64) NOT NULL, display_name text NOT NULL, selection_source text NOT NULL,
  expires_at timestamptz NOT NULL, consumed_at timestamptz, created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS user_files (
  id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT, object_key text NOT NULL UNIQUE,
  object_version_id text NOT NULL, display_name text NOT NULL, mime_type text NOT NULL,
  size_bytes bigint NOT NULL, sha256 char(64) NOT NULL, scan_status text NOT NULL CHECK(scan_status='clean'),
  scanner_version text NOT NULL, scanned_at timestamptz NOT NULL, created_at timestamptz NOT NULL, deleted_at timestamptz
);
CREATE TABLE IF NOT EXISTS device_events (
  id uuid PRIMARY KEY, device_id uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  event_id uuid NOT NULL, sequence bigint NOT NULL, event_type text NOT NULL, capability text,
  occurred_at timestamptz NOT NULL, received_at timestamptz NOT NULL, safe_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE(device_id,event_id), UNIQUE(device_id,sequence)
);
CREATE INDEX IF NOT EXISTS device_events_timeline_idx ON device_events(device_id,received_at DESC);
CREATE TABLE IF NOT EXISTS security_audit_events (
  id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  actor_type text NOT NULL, actor_id text NOT NULL, action text NOT NULL,
  target_type text NOT NULL, target_id text NOT NULL, outcome text NOT NULL,
  safe_metadata jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_audit_account_time_idx ON security_audit_events(account_id,created_at DESC);
CREATE TABLE IF NOT EXISTS data_requests (
  id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  request_type text NOT NULL CHECK(request_type IN ('export','delete')),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','completed','failed')),
  requested_by_user_id text NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz
);
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key text PRIMARY KEY, window_started_at timestamptz NOT NULL, count integer NOT NULL CHECK(count >= 0),
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY, checksum char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
