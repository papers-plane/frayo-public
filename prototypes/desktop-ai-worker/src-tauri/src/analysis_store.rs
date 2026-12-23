use crate::{catalog::Result, metadata::Analysis};
use rusqlite::{params, Connection, OptionalExtension};

pub fn find(db: &Connection, key: &str, force_tag: Option<&str>) -> Result<Option<(i64, bool)>> {
    Ok(db
        .query_row(
            "SELECT id,width IS NOT NULL FROM analysis WHERE cache_key=?1
         AND (?2 IS NULL OR scan_tag=?2) ORDER BY id DESC LIMIT 1",
            params![key, force_tag],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

pub fn save(db: &Connection, key: &str, tag: &str, analysis: Option<Analysis>) -> Result<i64> {
    let Some(a) = analysis else {
        return Ok(db.query_row(
            "INSERT INTO analysis(cache_key,scan_tag,exif_state,perceptual_state)
             VALUES(?1,?2,'missing','unrecognized') RETURNING id",
            params![key, tag],
            |row| row.get(0),
        )?);
    };
    let e = a.fields;
    Ok(db.query_row(
        "INSERT INTO analysis(cache_key,scan_tag,width,height,orientation,capture_local,capture_offset,capture_utc,
            camera_make,camera_model,lens_model,focal_mm,aperture,exposure_s,iso,latitude,longitude,exif_state,
            sha256,perceptual,perceptual_state,perceptual_version)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)
         RETURNING id",
        params![key,tag,a.width,a.height,e.orientation,e.capture_local,e.capture_offset,e.capture_utc,
            e.camera_make,e.camera_model,e.lens_model,e.focal_mm,e.aperture,e.exposure_s,e.iso,e.latitude,e.longitude,
            a.exif_state,a.sha256.as_slice(),a.perceptual,a.perceptual_state,a.perceptual.map(|_| crate::digests::PERCEPTUAL_VERSION)],
        |row| row.get(0),
    )?)
}
