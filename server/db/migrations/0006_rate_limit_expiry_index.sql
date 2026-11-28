BEGIN;

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
  ON devicecontrol.rate_limit_buckets(expires_at);

COMMIT;
