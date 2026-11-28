BEGIN;

ALTER TABLE devicecontrol.device_snapshots
  ADD COLUMN IF NOT EXISTS manufacturer text,
  ADD COLUMN IF NOT EXISTS model text,
  ADD COLUMN IF NOT EXISTS android_version text,
  ADD COLUMN IF NOT EXISTS android_sdk integer,
  ADD COLUMN IF NOT EXISTS app_version text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='device_snapshots_manufacturer_length_ck' AND conrelid='devicecontrol.device_snapshots'::regclass) THEN
    ALTER TABLE devicecontrol.device_snapshots ADD CONSTRAINT device_snapshots_manufacturer_length_ck
      CHECK (manufacturer IS NULL OR (length(manufacturer) BETWEEN 1 AND 80 AND btrim(manufacturer) <> '')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='device_snapshots_model_length_ck' AND conrelid='devicecontrol.device_snapshots'::regclass) THEN
    ALTER TABLE devicecontrol.device_snapshots ADD CONSTRAINT device_snapshots_model_length_ck
      CHECK (model IS NULL OR (length(model) BETWEEN 1 AND 120 AND btrim(model) <> '')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='device_snapshots_android_version_length_ck' AND conrelid='devicecontrol.device_snapshots'::regclass) THEN
    ALTER TABLE devicecontrol.device_snapshots ADD CONSTRAINT device_snapshots_android_version_length_ck
      CHECK (android_version IS NULL OR (length(android_version) BETWEEN 1 AND 40 AND btrim(android_version) <> '')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='device_snapshots_android_sdk_range_ck' AND conrelid='devicecontrol.device_snapshots'::regclass) THEN
    ALTER TABLE devicecontrol.device_snapshots ADD CONSTRAINT device_snapshots_android_sdk_range_ck
      CHECK (android_sdk IS NULL OR android_sdk BETWEEN 26 AND 100) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='device_snapshots_app_version_length_ck' AND conrelid='devicecontrol.device_snapshots'::regclass) THEN
    ALTER TABLE devicecontrol.device_snapshots ADD CONSTRAINT device_snapshots_app_version_length_ck
      CHECK (app_version IS NULL OR (length(app_version) BETWEEN 1 AND 40 AND btrim(app_version) <> '')) NOT VALID;
  END IF;
END $$;

ALTER TABLE devicecontrol.device_snapshots VALIDATE CONSTRAINT device_snapshots_manufacturer_length_ck;
ALTER TABLE devicecontrol.device_snapshots VALIDATE CONSTRAINT device_snapshots_model_length_ck;
ALTER TABLE devicecontrol.device_snapshots VALIDATE CONSTRAINT device_snapshots_android_version_length_ck;
ALTER TABLE devicecontrol.device_snapshots VALIDATE CONSTRAINT device_snapshots_android_sdk_range_ck;
ALTER TABLE devicecontrol.device_snapshots VALIDATE CONSTRAINT device_snapshots_app_version_length_ck;

COMMIT;
