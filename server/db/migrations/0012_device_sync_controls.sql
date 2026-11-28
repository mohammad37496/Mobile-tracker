BEGIN;

ALTER TABLE devicecontrol.devices
  ADD COLUMN IF NOT EXISTS sync_interval_minutes integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS sync_requested_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='devices_sync_interval_minutes_ck' AND conrelid='devicecontrol.devices'::regclass) THEN
    ALTER TABLE devicecontrol.devices ADD CONSTRAINT devices_sync_interval_minutes_ck
      CHECK (sync_interval_minutes IN (15,30,60)) NOT VALID;
  END IF;
END $$;

ALTER TABLE devicecontrol.devices VALIDATE CONSTRAINT devices_sync_interval_minutes_ck;

COMMIT;
