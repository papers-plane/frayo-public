-- Additive. No existing self-hosted account receives platform access.
CREATE TABLE platform_admin (
    login text PRIMARY KEY,
    role text NOT NULL CHECK (role IN ('super_admin','admin')),
    salt bytea NOT NULL, password_hash bytea NOT NULL,
    last_step bigint NOT NULL DEFAULT -1,
    failures int NOT NULL DEFAULT 0, retry_at timestamptz
);
CREATE TABLE platform_session (
    digest bytea PRIMARY KEY,
    login text NOT NULL REFERENCES platform_admin ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE TABLE invitation (
    id uuid PRIMARY KEY, digest bytea UNIQUE NOT NULL,
    note text NOT NULL, expires_at timestamptz NOT NULL,
    max_uses int NOT NULL CHECK(max_uses > 0),
    enabled boolean NOT NULL DEFAULT true,
    limits jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE hosted_user (
    account_id uuid PRIMARY KEY REFERENCES web_account,
    invitation_id uuid NOT NULL REFERENCES invitation,
    registered_at timestamptz NOT NULL DEFAULT now(),
    last_active timestamptz DEFAULT now(),
    paused boolean NOT NULL DEFAULT false,
    limits jsonb NOT NULL
);
CREATE INDEX invitation_uses ON hosted_user(invitation_id);
CREATE TABLE hosted_failure (
    recorded_at timestamptz NOT NULL DEFAULT now(), status int NOT NULL
);
CREATE TABLE platform_event (
    recorded_at timestamptz NOT NULL DEFAULT now(), login text NOT NULL,
    action text NOT NULL, target uuid
);
