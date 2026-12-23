CREATE TABLE account (
    id uuid PRIMARY KEY
);

CREATE TABLE site (
    id uuid PRIMARY KEY,
    upload_budget_bytes bigint NOT NULL CHECK (upload_budget_bytes > 0)
);

CREATE TABLE site_member (
    site_id uuid NOT NULL REFERENCES site,
    account_id uuid NOT NULL REFERENCES account,
    role text NOT NULL CHECK (role IN ('owner', 'contributor', 'viewer')),
    PRIMARY KEY (site_id, account_id)
);

CREATE TABLE device_token (
    token_sha256 bytea PRIMARY KEY CHECK (octet_length(token_sha256) = 32),
    site_id uuid NOT NULL,
    account_id uuid NOT NULL,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    FOREIGN KEY (site_id, account_id) REFERENCES site_member ON DELETE CASCADE
);

CREATE TABLE gallery (
    site_id uuid NOT NULL REFERENCES site,
    id uuid NOT NULL,
    slug text NOT NULL,
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    PRIMARY KEY (site_id, id),
    UNIQUE (site_id, slug)
);

CREATE TABLE library_binding (
    site_id uuid NOT NULL,
    id uuid NOT NULL,
    owner_id uuid NOT NULL,
    local_library_id uuid NOT NULL,
    PRIMARY KEY (site_id, id),
    UNIQUE (site_id, owner_id, local_library_id),
    FOREIGN KEY (site_id, owner_id) REFERENCES site_member
);

CREATE TABLE gallery_library (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    library_id uuid NOT NULL,
    active boolean NOT NULL DEFAULT true,
    PRIMARY KEY (site_id, gallery_id, library_id),
    FOREIGN KEY (site_id, gallery_id) REFERENCES gallery,
    FOREIGN KEY (site_id, library_id) REFERENCES library_binding
);

CREATE TABLE release (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    id uuid NOT NULL,
    author_id uuid NOT NULL,
    client_release_id uuid NOT NULL,
    expected_revision bigint NOT NULL CHECK (expected_revision >= 0),
    manifest_bytes bytea NOT NULL,
    manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
    reserved_bytes bigint NOT NULL CHECK (reserved_bytes > 0),
    state text NOT NULL DEFAULT 'uploading' CHECK (state = 'uploading'),
    PRIMARY KEY (site_id, gallery_id, id),
    UNIQUE (site_id, author_id, client_release_id),
    FOREIGN KEY (site_id, gallery_id) REFERENCES gallery,
    FOREIGN KEY (site_id, author_id) REFERENCES site_member
);

CREATE TABLE release_library (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    library_id uuid NOT NULL,
    PRIMARY KEY (site_id, gallery_id, release_id, library_id),
    FOREIGN KEY (site_id, gallery_id, release_id) REFERENCES release,
    FOREIGN KEY (site_id, gallery_id, library_id) REFERENCES gallery_library
);

CREATE TABLE release_part (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    byte_count integer NOT NULL CHECK (byte_count > 0),
    mime text NOT NULL CHECK (mime = 'image/jpeg'),
    width integer NOT NULL CHECK (width > 0),
    height integer NOT NULL CHECK (height > 0),
    PRIMARY KEY (site_id, gallery_id, release_id, sha256),
    FOREIGN KEY (site_id, gallery_id, release_id) REFERENCES release
);

CREATE TABLE release_item (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    id uuid NOT NULL,
    library_id uuid NOT NULL,
    position integer NOT NULL CHECK (position >= 0),
    display_sha256 text NOT NULL,
    PRIMARY KEY (site_id, gallery_id, release_id, id),
    UNIQUE (site_id, gallery_id, release_id, position),
    FOREIGN KEY (site_id, gallery_id, release_id, library_id) REFERENCES release_library,
    FOREIGN KEY (site_id, gallery_id, release_id, display_sha256) REFERENCES release_part
);
