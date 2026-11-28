BEGIN;

ALTER TABLE devicecontrol.accounts
  ADD COLUMN IF NOT EXISTS collection_paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS collection_pause_updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS collection_pause_version integer NOT NULL DEFAULT 0 CHECK (collection_pause_version >= 0),
  ADD COLUMN IF NOT EXISTS collection_pause_actor_id text;

COMMIT;
