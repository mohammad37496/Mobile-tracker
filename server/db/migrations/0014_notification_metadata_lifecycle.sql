BEGIN;

ALTER TABLE devicecontrol.notification_metadata_events
  ADD COLUMN IF NOT EXISTS app_label varchar(80) NOT NULL DEFAULT 'برنامه ناشناس',
  ADD COLUMN IF NOT EXISTS notification_key_hash char(64),
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
  ADD COLUMN IF NOT EXISTS removed_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS notification_metadata_key_idx
  ON devicecontrol.notification_metadata_events(device_id, notification_key_hash)
  WHERE notification_key_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS notification_metadata_package_time_idx
  ON devicecontrol.notification_metadata_events(device_id, package_name, received_at DESC);

COMMIT;
