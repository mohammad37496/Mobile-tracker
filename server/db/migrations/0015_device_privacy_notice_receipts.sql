BEGIN;

ALTER TABLE devicecontrol.devices
  ADD COLUMN IF NOT EXISTS privacy_notice_version text,
  ADD COLUMN IF NOT EXISTS privacy_notice_accepted_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='devices_privacy_notice_receipt_pair_ck' AND conrelid='devicecontrol.devices'::regclass) THEN
    ALTER TABLE devicecontrol.devices ADD CONSTRAINT devices_privacy_notice_receipt_pair_ck
      CHECK (
        (privacy_notice_version IS NULL AND privacy_notice_accepted_at IS NULL) OR
        (privacy_notice_version IS NOT NULL AND length(privacy_notice_version) BETWEEN 1 AND 32
          AND btrim(privacy_notice_version) <> '' AND privacy_notice_accepted_at IS NOT NULL)
      ) NOT VALID;
  END IF;
END $$;

ALTER TABLE devicecontrol.devices
  VALIDATE CONSTRAINT devices_privacy_notice_receipt_pair_ck;

COMMIT;
