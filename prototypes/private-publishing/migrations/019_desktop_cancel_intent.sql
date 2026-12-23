CREATE TABLE desktop_cancel_intent (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    account_id uuid NOT NULL,
    device_id uuid NOT NULL REFERENCES paired_device ON DELETE CASCADE,
    client_release_id uuid NOT NULL,
    PRIMARY KEY (site_id, gallery_id, account_id, device_id, client_release_id),
    FOREIGN KEY (site_id, gallery_id) REFERENCES gallery ON DELETE CASCADE,
    FOREIGN KEY (site_id, account_id) REFERENCES site_member ON DELETE CASCADE
);
