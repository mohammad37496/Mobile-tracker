BEGIN;

ALTER TABLE devicecontrol.devices
  ADD COLUMN IF NOT EXISTS android_version text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='devices_android_version_length_ck'
      AND conrelid='devicecontrol.devices'::regclass
  ) THEN
    ALTER TABLE devicecontrol.devices
      ADD CONSTRAINT devices_android_version_length_ck
      CHECK (android_version IS NULL OR length(android_version) <= 40) NOT VALID;
  END IF;
END $$;

ALTER TABLE devicecontrol.devices VALIDATE CONSTRAINT devices_android_version_length_ck;

COMMIT;
