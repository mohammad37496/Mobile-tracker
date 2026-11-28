BEGIN;

-- A durable, lease-based queue. A job is committed with its user request, so
-- an accepted request can never be mistaken for completed work.
CREATE TABLE IF NOT EXISTS devicecontrol.data_request_jobs (
  id uuid PRIMARY KEY,
  data_request_id uuid NOT NULL UNIQUE REFERENCES devicecontrol.data_requests(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL REFERENCES devicecontrol.accounts(id) ON DELETE RESTRICT,
  job_type text NOT NULL CHECK (job_type IN ('export','delete')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS data_request_jobs_claim_idx
  ON devicecontrol.data_request_jobs(status, available_at, created_at)
  WHERE status IN ('pending','processing');
CREATE INDEX IF NOT EXISTS data_request_jobs_account_idx
  ON devicecontrol.data_request_jobs(account_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS data_requests_one_active_type_idx
  ON devicecontrol.data_requests(account_id, request_type)
  WHERE status IN ('pending','processing');
CREATE UNIQUE INDEX IF NOT EXISTS data_requests_id_account_idx
  ON devicecontrol.data_requests(id, account_id);

-- Export artifacts are private, owner-scoped and short-lived. Credential
-- hashes, bearer tokens and refresh secrets are never included in exports.
CREATE TABLE IF NOT EXISTS devicecontrol.data_request_artifacts (
  data_request_id uuid PRIMARY KEY REFERENCES devicecontrol.data_requests(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL REFERENCES devicecontrol.accounts(id) ON DELETE RESTRICT,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'),
  content_type text NOT NULL DEFAULT 'application/json',
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS data_request_artifacts_expiry_idx
  ON devicecontrol.data_request_artifacts(expires_at);

-- Enforce cross-tenant consistency for newly written rows without blocking
-- deployment on any pre-existing rows that may need a separate data audit.
CREATE UNIQUE INDEX IF NOT EXISTS device_credential_families_id_device_idx
  ON devicecontrol.device_credential_families(id, device_id);
CREATE UNIQUE INDEX IF NOT EXISTS capability_grants_id_device_idx
  ON devicecontrol.capability_grants(id, device_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='data_request_jobs_request_account_fk' AND conrelid='devicecontrol.data_request_jobs'::regclass) THEN
    ALTER TABLE devicecontrol.data_request_jobs
      ADD CONSTRAINT data_request_jobs_request_account_fk
      FOREIGN KEY (data_request_id, account_id)
      REFERENCES devicecontrol.data_requests(id, account_id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='data_request_artifacts_request_account_fk' AND conrelid='devicecontrol.data_request_artifacts'::regclass) THEN
    ALTER TABLE devicecontrol.data_request_artifacts
      ADD CONSTRAINT data_request_artifacts_request_account_fk
      FOREIGN KEY (data_request_id, account_id)
      REFERENCES devicecontrol.data_requests(id, account_id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='device_credentials_family_device_fk' AND conrelid='devicecontrol.device_credentials'::regclass) THEN
    ALTER TABLE devicecontrol.device_credentials
      ADD CONSTRAINT device_credentials_family_device_fk
      FOREIGN KEY (family_id, device_id)
      REFERENCES devicecontrol.device_credential_families(id, device_id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='upload_intents_device_account_fk' AND conrelid='devicecontrol.upload_intents'::regclass) THEN
    ALTER TABLE devicecontrol.upload_intents
      ADD CONSTRAINT upload_intents_device_account_fk
      FOREIGN KEY (device_id, account_id)
      REFERENCES devicecontrol.devices(id, account_id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='upload_intents_grant_device_fk' AND conrelid='devicecontrol.upload_intents'::regclass) THEN
    ALTER TABLE devicecontrol.upload_intents
      ADD CONSTRAINT upload_intents_grant_device_fk
      FOREIGN KEY (capability_grant_id, device_id)
      REFERENCES devicecontrol.capability_grants(id, device_id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='user_files_device_account_fk' AND conrelid='devicecontrol.user_files'::regclass) THEN
    ALTER TABLE devicecontrol.user_files
      ADD CONSTRAINT user_files_device_account_fk
      FOREIGN KEY (device_id, account_id)
      REFERENCES devicecontrol.devices(id, account_id) NOT VALID;
  END IF;
END $$;

COMMIT;
