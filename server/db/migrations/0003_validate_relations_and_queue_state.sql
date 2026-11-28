BEGIN;

-- Validate the tenant-consistency foreign keys added as NOT VALID in 0002.
-- If existing rows violate a relationship, this migration fails without
-- changing or deleting those rows; reconcile them with a reviewed migration.
ALTER TABLE devicecontrol.data_request_jobs VALIDATE CONSTRAINT data_request_jobs_request_account_fk;
ALTER TABLE devicecontrol.data_request_artifacts VALIDATE CONSTRAINT data_request_artifacts_request_account_fk;
ALTER TABLE devicecontrol.device_credentials VALIDATE CONSTRAINT device_credentials_family_device_fk;
ALTER TABLE devicecontrol.upload_intents VALIDATE CONSTRAINT upload_intents_device_account_fk;
ALTER TABLE devicecontrol.upload_intents VALIDATE CONSTRAINT upload_intents_grant_device_fk;
ALTER TABLE devicecontrol.user_files VALIDATE CONSTRAINT user_files_device_account_fk;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='data_request_jobs_attempts_bounds_ck' AND conrelid='devicecontrol.data_request_jobs'::regclass) THEN
    ALTER TABLE devicecontrol.data_request_jobs
      ADD CONSTRAINT data_request_jobs_attempts_bounds_ck
      CHECK (attempts >= 0 AND max_attempts BETWEEN 1 AND 10 AND attempts <= max_attempts) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='data_request_jobs_lease_state_ck' AND conrelid='devicecontrol.data_request_jobs'::regclass) THEN
    ALTER TABLE devicecontrol.data_request_jobs
      ADD CONSTRAINT data_request_jobs_lease_state_ck
      CHECK ((status='processing' AND locked_at IS NOT NULL AND locked_by IS NOT NULL)
          OR (status<>'processing' AND locked_at IS NULL AND locked_by IS NULL)) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='data_request_jobs_completion_state_ck' AND conrelid='devicecontrol.data_request_jobs'::regclass) THEN
    ALTER TABLE devicecontrol.data_request_jobs
      ADD CONSTRAINT data_request_jobs_completion_state_ck
      CHECK ((status='completed') = (completed_at IS NOT NULL)) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='data_request_artifacts_expiry_ck' AND conrelid='devicecontrol.data_request_artifacts'::regclass) THEN
    ALTER TABLE devicecontrol.data_request_artifacts
      ADD CONSTRAINT data_request_artifacts_expiry_ck
      CHECK (expires_at > created_at) NOT VALID;
  END IF;
END $$;

ALTER TABLE devicecontrol.data_request_jobs VALIDATE CONSTRAINT data_request_jobs_attempts_bounds_ck;
ALTER TABLE devicecontrol.data_request_jobs VALIDATE CONSTRAINT data_request_jobs_lease_state_ck;
ALTER TABLE devicecontrol.data_request_jobs VALIDATE CONSTRAINT data_request_jobs_completion_state_ck;
ALTER TABLE devicecontrol.data_request_artifacts VALIDATE CONSTRAINT data_request_artifacts_expiry_ck;

COMMIT;
