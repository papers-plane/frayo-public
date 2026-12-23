CREATE TABLE desktop_owner (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    account_id uuid UNIQUE NOT NULL REFERENCES account,
    login text UNIQUE NOT NULL,
    salt bytea NOT NULL,
    failures integer NOT NULL DEFAULT 0,
    retry_after timestamptz,
    password_hash bytea NOT NULL
);
CREATE TABLE paired_device (
    id uuid PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES account,
    label text NOT NULL,
    token_hash bytea UNIQUE NOT NULL,
    issued_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz
);
