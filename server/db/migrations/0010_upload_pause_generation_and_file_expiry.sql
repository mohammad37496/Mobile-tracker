BEGIN;

ALTER TABLE devicecontrol.upload_intents
  ADD COLUMN IF NOT EXISTS collection_pause_version integer NOT NULL DEFAULT 0
  CHECK (collection_pause_version >= 0);

ALTER TABLE devicecontrol.user_files
  ADD COLUMN IF NOT EXISTS upload_url_expires_at timestamptz;

-- Existing intents created before pause-generation tracking are invalidated
-- whenever their account has ever crossed a pause/resume generation.
UPDATE devicecontrol.upload_intents i
SET collection_pause_version = GREATEST(a.collection_pause_version - 1, 0)
FROM devicecontrol.accounts a
WHERE a.id = i.account_id
  AND i.collection_pause_version = 0
  AND a.collection_pause_version > 0;

-- Preserve the signed URL's expiry on the durable file record. Unknown legacy
-- values remain NULL and must be repaired from trusted inventory, never guessed.
UPDATE devicecontrol.user_files f
SET upload_url_expires_at = i.expires_at
FROM devicecontrol.upload_intents i
WHERE i.id = f.id
  AND i.account_id = f.account_id
  AND i.device_id = f.device_id
  AND i.consumed_at IS NOT NULL
  AND f.upload_url_expires_at IS NULL;

CREATE INDEX IF NOT EXISTS user_files_upload_url_expiry_idx
  ON devicecontrol.user_files(upload_url_expires_at);

COMMIT;
