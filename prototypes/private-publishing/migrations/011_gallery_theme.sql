CREATE TABLE gallery_site_theme (
    site_id uuid PRIMARY KEY REFERENCES site,
    theme_id text NOT NULL CHECK (theme_id IN ('portfolio', 'contact-sheet')),
    version text NOT NULL,
    config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object')
);
