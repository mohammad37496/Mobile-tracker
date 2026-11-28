BEGIN;

-- Existing v1 allowlists and consent receipts remain unchanged and therefore fail closed.
-- New owner allowlists must carry the v2 disclosure acknowledging exact organization-approved package IDs.
ALTER TABLE devicecontrol.notification_app_allowlists
  ALTER COLUMN grant_version SET DEFAULT 'notification-metadata-v2';

COMMIT;
