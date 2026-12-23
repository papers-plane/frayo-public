use crate::catalog::Result;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Instant;

const PAGE_SIZE: usize = 128;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cursor {
    revision: String,
    root_id: i64,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Photo {
    root_id: i64,
    path: String,
    width: Option<u32>,
    height: Option<u32>,
    captured_at: Option<String>,
    camera_model: Option<String>,
    sha: String,
    imported: Option<i64>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    bytes: Option<i64>,
    camera_make: Option<String>,
    perceptual_v1: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    revision: String,
    reset: bool,
    photos: Vec<Photo>,
    next_cursor: Option<Cursor>,
    query_ms: f64,
}

// Only first imports expose a bounded provisional page. Never replace a committed
// snapshot with a partial rescan. Publication still requires committed rows.
pub fn incoming(db: &Connection, root: i64) -> Result<Vec<Photo>> {
    let mut stmt=db.prepare("SELECT p.path,a.width,a.height,a.orientation,a.capture_local,a.camera_model,
        lower(hex(a.sha256)),a.latitude,a.longitude,p.size,a.camera_make FROM pending p JOIN analysis a ON a.id=p.analysis_id
        JOIN roots r ON r.id=p.root_id AND r.attempt=p.attempt
        WHERE p.root_id=?1 AND r.bound=1 AND r.status='scanning' AND p.state='valid'
        AND a.sha256 IS NOT NULL AND NOT EXISTS(SELECT 1 FROM photos WHERE root_id=?1)
        ORDER BY p.path LIMIT 128")?;
    let rows = stmt.query_map([root], |row| {
        let (mut width, mut height) = (row.get(1)?, row.get(2)?);
        if matches!(row.get::<_, Option<u32>>(3)?, Some(5..=8)) {
            std::mem::swap(&mut width, &mut height);
        }
        Ok(Photo {
            root_id: root,
            path: row.get(0)?,
            width,
            height,
            captured_at: row.get(4)?,
            camera_model: row.get(5)?,
            sha: row.get(6)?,
            imported: None,
            latitude: row.get(7)?,
            longitude: row.get(8)?,
            bytes: row.get(9)?,
            camera_make: row.get(10)?,
            perceptual_v1: None,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn revision(db: &Connection, library: &str) -> Result<String> {
    // Publish changes a source's status in the same transaction as the photo rows.
    // Pending scan batches leave this token alone. Unbinding advances the attempt.
    let mut digest = Sha256::new();
    digest.update(library.as_bytes());
    let mut query =
        db.prepare("SELECT id, attempt, status FROM roots WHERE bound=1 ORDER BY id")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        digest.update(row.get::<_, i64>(0)?.to_le_bytes());
        digest.update(row.get::<_, i64>(1)?.to_le_bytes());
        digest.update(row.get_ref(2)?.as_str()?.as_bytes());
        digest.update([0]);
    }
    Ok(digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

pub fn page(db: &mut Connection, library: &str, cursor: Option<Cursor>) -> Result<Page> {
    let started = Instant::now();
    let tx = db.transaction()?;
    let revision = revision(&tx, library)?;
    let reset = cursor
        .as_ref()
        .is_some_and(|cursor| cursor.revision != revision);
    let (root_id, path) = cursor
        .filter(|_| !reset)
        .map_or((0, String::new()), |cursor| (cursor.root_id, cursor.path));
    let mut photos = tx
        .prepare(
            "SELECT p.root_id,p.path,a.width,a.height,a.orientation,a.capture_local,a.camera_model,lower(hex(a.sha256)),p.imported,a.latitude,a.longitude,
                    p.size,a.camera_make,CASE WHEN a.perceptual_version=1 THEN a.perceptual END
             FROM photos p JOIN roots r ON r.id=p.root_id
             LEFT JOIN analysis a ON a.id=p.analysis_id
             WHERE (p.root_id,p.path)>(?1,?2) AND r.bound=1 AND p.state='valid'
             ORDER BY p.root_id,p.path LIMIT ?3",
        )?
        .query_map(params![root_id, path, PAGE_SIZE as i64 + 1], |row| {
            let (mut width, mut height) = (row.get(2)?, row.get(3)?);
            if matches!(row.get::<_, Option<u32>>(4)?, Some(5..=8)) {
                std::mem::swap(&mut width, &mut height);
            }
            Ok(Photo {
                root_id: row.get(0)?,
                path: row.get(1)?,
                width,
                height,
                captured_at: row.get(5)?,
                camera_model: row.get(6)?,
                sha:row.get(7)?, imported:row.get(8)?, latitude:row.get(9)?,longitude:row.get(10)?,
                bytes: row.get(11)?,
                camera_make: row.get(12)?,
                perceptual_v1: row.get::<_, Option<i64>>(13)?.map(|hash| format!("{hash:016x}")),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    tx.commit()?;
    let next_cursor = if photos.len() > PAGE_SIZE {
        photos.pop();
        photos.last().map(|photo| Cursor {
            revision: revision.clone(),
            root_id: photo.root_id,
            path: photo.path.clone(),
        })
    } else {
        None
    };
    Ok(Page {
        revision,
        reset,
        photos,
        next_cursor,
        query_ms: started.elapsed().as_secs_f64() * 1000.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{catalog::Catalogs, scan};
    use std::{fs, sync::atomic::AtomicBool};

    #[test]
    fn committed_pages_seek_across_sources_and_invalidate() -> Result<()> {
        let fixture = tempfile::tempdir()?;
        let catalogs = Catalogs::new(fixture.path().join("data"))?;
        let library = catalogs.create("Gallery")?;
        let first = fixture.path().join("first");
        let second = fixture.path().join("second");
        fs::create_dir(&first)?;
        fs::create_dir(&second)?;
        catalogs.bind(&library, vec![first, second])?;
        let mut db = catalogs.library(&library)?;
        db.execute_batch(
            "INSERT INTO analysis(id,cache_key,scan_tag,width,height,orientation,exif_state,perceptual_state)
               VALUES(1,'fixture','fixture',400,200,6,'available','available');
             WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<260)
             INSERT INTO photos(root_id,path,state,analysis_id)
               SELECT (i/130)+1,printf('%03d.jpg',i%130),'valid',1 FROM n WHERE i<260;",
        )?;
        let mut seen = Vec::new();
        let mut cursor = None;
        loop {
            let batch = page(&mut db, &library, cursor)?;
            assert!(!batch.reset);
            for photo in batch.photos {
                assert_eq!((photo.width, photo.height), (Some(200), Some(400)));
                seen.push((photo.root_id, photo.path));
            }
            cursor = batch.next_cursor;
            if cursor.is_none() {
                break;
            }
        }
        assert_eq!(seen.len(), 260);
        assert!(seen.windows(2).all(|pair| pair[0] < pair[1]));

        let cursor = page(&mut db, &library, None)?.next_cursor;
        assert_eq!(
            scan::scan(&catalogs, &library, 1, &AtomicBool::new(false))?,
            scan::Outcome::Complete
        );
        let batch = page(&mut db, &library, cursor)?;
        assert!(batch.reset);
        assert!(batch.photos.iter().all(|photo| photo.root_id == 2));
        catalogs.unbind(&library, 2)?;
        let batch = page(&mut db, &library, batch.next_cursor)?;
        assert!(batch.reset && batch.photos.is_empty());
        Ok(())
    }
}
