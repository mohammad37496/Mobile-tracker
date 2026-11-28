BEGIN;

ALTER TABLE devicecontrol.device_snapshots
  ADD COLUMN IF NOT EXISTS received_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS device_snapshots_received_at_idx
  ON devicecontrol.device_snapshots(received_at);

CREATE INDEX IF NOT EXISTS device_events_received_at_idx
  ON devicecontrol.device_events(received_at);

COMMIT;
