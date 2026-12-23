ALTER TABLE photos ADD COLUMN imported INTEGER;
ALTER TABLE photos ADD COLUMN modified INTEGER;
ALTER TABLE photos ADD COLUMN filename TEXT;
ALTER TABLE pending ADD COLUMN modified INTEGER;
ALTER TABLE pending ADD COLUMN filename TEXT;

CREATE INDEX photos_imported ON photos(imported,root_id,path);
CREATE INDEX photos_modified ON photos(modified,root_id,path);
CREATE INDEX analysis_gps ON analysis(latitude,longitude) WHERE latitude IS NOT NULL AND longitude IS NOT NULL;
CREATE VIEW discovery AS
SELECT p.root_id,p.path,coalesce(p.filename,p.path) AS filename,p.size,p.imported,p.modified,p.format,
       a.sha256 AS sha,a.capture_local,
       coalesce(a.capture_local,strftime('%Y-%m-%dT%H:%M:%S',p.modified,'unixepoch','localtime')) AS moment,
       a.camera_make,a.camera_model,a.lens_model,a.latitude,a.longitude,
       CASE WHEN a.orientation BETWEEN 5 AND 8 THEN a.height ELSE a.width END AS width,
       CASE WHEN a.orientation BETWEEN 5 AND 8 THEN a.width ELSE a.height END AS height,
       (a.exif_state='available' AND a.capture_local IS NOT NULL AND a.camera_model IS NOT NULL
          AND a.lens_model IS NOT NULL AND a.iso IS NOT NULL AND a.aperture IS NOT NULL AND a.exposure_s IS NOT NULL) AS complete,
       coalesce(v.stars,0) AS stars,coalesce(v.flag,'unmarked') AS flag,v.tags
FROM photos p JOIN roots r ON r.id=p.root_id AND r.bound=1
LEFT JOIN analysis a ON a.id=p.analysis_id LEFT JOIN review v ON v.sha=a.sha256 WHERE p.state='valid';
CREATE TABLE map_preferences(singleton INTEGER PRIMARY KEY CHECK(singleton=1), enabled INTEGER NOT NULL CHECK(enabled IN(0,1))) STRICT;
INSERT INTO map_preferences VALUES(1,0);
PRAGMA user_version=4;
