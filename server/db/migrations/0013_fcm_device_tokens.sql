BEGIN;

CREATE TABLE IF NOT EXISTS devicecontrol.device_push_tokens (
  device_id uuid PRIMARY KEY REFERENCES devicecontrol.devices(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES devicecontrol.accounts(id) ON DELETE CASCADE,
  token_ciphertext text NOT NULL,
  token_iv text NOT NULL,
  token_auth_tag text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT device_push_tokens_ciphertext_ck CHECK (length(token_ciphertext) BETWEEN 1 AND 8192),
  CONSTRAINT device_push_tokens_iv_ck CHECK (length(token_iv) = 16),
  CONSTRAINT device_push_tokens_tag_ck CHECK (length(token_auth_tag) = 24)
);

CREATE INDEX IF NOT EXISTS device_push_tokens_account_idx
  ON devicecontrol.device_push_tokens(account_id, updated_at DESC);

COMMIT;
