BEGIN;

ALTER TABLE devicecontrol.devices
  ADD COLUMN IF NOT EXISTS asset_code varchar(32);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='devicecontrol.devices'::regclass
      AND conname='devices_asset_code_format_ck'
  ) THEN
    ALTER TABLE devicecontrol.devices
      ADD CONSTRAINT devices_asset_code_format_ck
      CHECK (asset_code IS NULL OR asset_code ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$') NOT VALID;
  END IF;
END $$;

ALTER TABLE devicecontrol.devices VALIDATE CONSTRAINT devices_asset_code_format_ck;

CREATE UNIQUE INDEX IF NOT EXISTS devices_account_asset_code_uq
  ON devicecontrol.devices(account_id, asset_code)
  WHERE asset_code IS NOT NULL;

COMMIT;
