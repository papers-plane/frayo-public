CREATE TABLE diagnostic_ticket (
    id uuid PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES hosted_user(account_id),
    created_at timestamptz NOT NULL DEFAULT now(),
    report jsonb NOT NULL CHECK (octet_length(report::text) <= 65536)
);
CREATE INDEX diagnostic_owner_time ON diagnostic_ticket(account_id,created_at);
