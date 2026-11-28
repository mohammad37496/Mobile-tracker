BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS account_members_account_user_role_uq
  ON devicecontrol.account_members(account_id,user_id,role);

CREATE TABLE IF NOT EXISTS devicecontrol.account_member_credentials (
  account_id uuid NOT NULL,
  user_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','reader')),
  username text NOT NULL CHECK (username=lower(username) AND username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'),
  password_hash text NOT NULL CHECK (password_hash LIKE 'scrypt$%' AND length(password_hash) BETWEEN 100 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(account_id,user_id),
  CONSTRAINT account_member_credentials_membership_fk
    FOREIGN KEY(account_id,user_id,role)
    REFERENCES devicecontrol.account_members(account_id,user_id,role)
    ON UPDATE CASCADE ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS account_member_credentials_username_uq
  ON devicecontrol.account_member_credentials(account_id,username);
CREATE INDEX IF NOT EXISTS account_member_credentials_account_role_idx
  ON devicecontrol.account_member_credentials(account_id,role,created_at);

COMMIT;
