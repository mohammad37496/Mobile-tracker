BEGIN;

CREATE INDEX IF NOT EXISTS upload_intents_expiry_idx
  ON devicecontrol.upload_intents(expires_at);

CREATE INDEX IF NOT EXISTS data_requests_account_requested_idx
  ON devicecontrol.data_requests(account_id, requested_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS location_samples_received_at_idx
  ON devicecontrol.location_samples(received_at);

CREATE INDEX IF NOT EXISTS notification_metadata_received_at_idx
  ON devicecontrol.notification_metadata_events(received_at);

CREATE INDEX IF NOT EXISTS installed_app_snapshots_received_at_idx
  ON devicecontrol.installed_app_snapshots(received_at);

COMMIT;
