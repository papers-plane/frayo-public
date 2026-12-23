ALTER TABLE web_session ADD COLUMN purpose text NOT NULL DEFAULT 'admin'
    CHECK (purpose IN ('admin', 'visitor'));

ALTER TABLE gallery DROP CONSTRAINT gallery_audience_check;
ALTER TABLE gallery ADD CONSTRAINT gallery_audience_check CHECK (audience IN ('public', 'friends', 'private'));
-- Older API releases already conceal inactive galleries.
ALTER TABLE gallery ADD CONSTRAINT gallery_private_inactive CHECK (audience <> 'private' OR NOT active);
CREATE INDEX gallery_visitor_order ON gallery (site_id, position, id)
    WHERE active AND audience IN ('public', 'friends') AND current_release_id IS NOT NULL;
