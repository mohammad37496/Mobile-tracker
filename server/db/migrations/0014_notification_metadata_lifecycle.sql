BEGIN;

ALTER TABLE devicecontrol.notification_metadata_events
  ADD COLUMN IF NOT EXISTS app_label varchar(80) NOT NULL DEFAULT 'برنامه ناشناس',
  ADD COLUMN IF NOT EXISTS notification_key_hash char(64),
  ADD COLUMN IF NOT EXISTS status text DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS removed_at timestamptz;

UPDATE devicecontrol.notification_metadata_events SET status='active' WHERE status IS NULL;
ALTER TABLE devicecontrol.notification_metadata_events
  ALTER COLUMN status SET DEFAULT 'active',
  ALTER COLUMN status SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='notification_metadata_events_status_ck'
      AND conrelid='devicecontrol.notification_metadata_events'::regclass
  ) THEN
    ALTER TABLE devicecontrol.notification_metadata_events
      ADD CONSTRAINT notification_metadata_events_status_ck
      CHECK (status IN ('active','removed')) NOT VALID;
  END IF;
END $$;

ALTER TABLE devicecontrol.notification_metadata_events
  VALIDATE CONSTRAINT notification_metadata_events_status_ck;

CREATE UNIQUE INDEX IF NOT EXISTS notification_metadata_key_idx
  ON devicecontrol.notification_metadata_events(device_id, notification_key_hash)
  WHERE notification_key_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS notification_metadata_package_time_idx
  ON devicecontrol.notification_metadata_events(device_id, package_name, received_at DESC);

COMMIT;
