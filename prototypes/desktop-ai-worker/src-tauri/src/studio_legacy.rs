use crate::catalog::{open_read_only, Catalogs, Result};
use rusqlite::{named_params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSummary {
    studio_revision: Option<i64>,
    studio_picks: usize,
    legacy_picks: usize,
    legacy_rejections: usize,
    conflicts: usize,
    legacy_outside_scope: usize,
    legacy_drafts: i64,
    legacy_publication_entries: i64,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct AlbumReview {
    roots: Vec<i64>,
    shallow: Vec<i64>,
    picks: HashSet<String>,
    edits: HashMap<String, Edit>,
}

#[derive(Deserialize)]
struct Edit {
    flag: Option<String>,
}

pub(super) fn inspect(catalogs: &Catalogs, library: &str) -> Result<ReviewSummary> {
    let mut catalog = catalogs.inspect_library(library)?;
    let studio_path = catalogs.data_path().join("studio.sqlite");
    let studio = if studio_path.try_exists()? {
        open_read_only(&studio_path)?
            .query_row(
                "SELECT revision,body FROM albums WHERE library=?1",
                [library],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?
    } else {
        None
    };
    let mut summary = ReviewSummary::default();
    let album: Option<AlbumReview> = studio.map(|(revision, body)| {
        summary.studio_revision = Some(revision);
        serde_json::from_str(&body)
    }).transpose()?;
    summary.studio_picks = album.as_ref().map_or(0, |album| album.picks.len());
    let snapshot = catalog.transaction()?;
    let version: u32 = snapshot.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version < 3 {
        return Ok(summary);
    }
    if version > crate::migration::VERSION {
        return Err("不支持的图库数据库版本".into());
    }
    summary.legacy_drafts = snapshot.query_row("SELECT count(*) FROM drafts", [], |row| row.get(0))?;
    summary.legacy_publication_entries =
        snapshot.query_row("SELECT count(*) FROM publications", [], |row| row.get(0))?;
    let roots = serde_json::to_string(&album.as_ref().map(|album| &album.roots))?;
    let shallow = serde_json::to_string(&album.as_ref().map(|album| &album.shallow))?;
    let mut stmt = snapshot.prepare(
        "SELECT lower(hex(v.sha)), v.flag, c.sha IS NOT NULL,
            EXISTS(SELECT 1 FROM analysis a
                JOIN photos p ON p.analysis_id=a.id AND p.state='valid'
                JOIN roots r ON r.id=p.root_id AND r.bound=1
                WHERE a.sha256=v.sha AND p.root_id IN (SELECT value FROM json_each(:roots))
                AND (p.root_id NOT IN (SELECT value FROM json_each(:shallow))
                    OR (instr(p.path,'/')=0 AND instr(p.path,char(92))=0)))
        FROM review v LEFT JOIN curated c ON c.sha=v.sha
        WHERE v.flag <> 'unmarked' OR c.sha IS NOT NULL",
    )?;
    let rows = stmt.query_map(named_params! {":roots":roots,":shallow":shallow}, |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, bool>(2)?,
            row.get::<_, bool>(3)?))
    })?;
    for row in rows {
        let (sha, flag, curated, in_source) = row?;
        let legacy_pick = curated || flag == "keep";
        let legacy_reject = flag == "reject";
        summary.legacy_picks += usize::from(legacy_pick);
        summary.legacy_rejections += usize::from(legacy_reject);
        let studio_pick = album.as_ref().is_some_and(|album| album.picks.contains(&sha));
        if album.is_some() && !in_source && !studio_pick {
            summary.legacy_outside_scope += 1;
        }
        let studio_reject = album.as_ref().and_then(|album| album.edits.get(&sha))
            .is_some_and(|edit| edit.flag.as_deref() == Some("排除"));
        if (legacy_pick && (legacy_reject || studio_reject)) || (studio_pick && legacy_reject) {
            summary.conflicts += 1;
        }
    }
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use serde_json::json;
    use std::fs;

    fn seed(db: &Connection) -> Result<()> {
        db.execute_batch(
            "INSERT INTO roots(id,path,identity) VALUES(1,'fixtures','fixtures');
            INSERT INTO analysis(id,cache_key,scan_tag,sha256,exif_state,perceptual_state)
                VALUES(1,'fixture','fixture',unhex(printf('%064x',1)),'missing','limited'),
                    (2,'fixture','fixture',unhex(printf('%064x',2)),'missing','limited'),
                    (3,'fixture','fixture',unhex(printf('%064x',3)),'missing','limited');
            INSERT INTO photos(root_id,path,state,analysis_id) VALUES
                (1,'a.jpg','valid',1),(1,'nested/b.jpg','valid',2),(1,'c.jpg','valid',3);",
        )?;
        Ok(())
    }

    #[test]
    fn inspection_is_repeatable_and_does_not_edit_legacy_or_studio() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let catalogs = Catalogs::new(temp.path().into())?;
        let first = catalogs.create("first")?;
        let second = catalogs.create("second")?;
        let old_only = catalogs.create("old only")?;
        assert!(!catalogs.data_path().join("studio.sqlite").exists());
        assert_eq!(inspect(&catalogs, &old_only)?.studio_revision, None);
        assert!(!catalogs.data_path().join("studio.sqlite").exists());
        {
            let db = catalogs.library(&first)?;
            seed(&db)?;
            db.execute_batch(
                "UPDATE review SET flag='reject' WHERE sha=unhex(printf('%064x',1));
                INSERT INTO curated(sha,position,note) VALUES(unhex(printf('%064x',2)),3,'legacy note');
                INSERT INTO drafts(sha,site,gallery,audience,gps,exif) VALUES
                    (unhex(printf('%064x',1)),'qa','draft','Friends','strip','strip');
                INSERT INTO publications(sha,site,gallery,version,audience,status) VALUES
                    (unhex(printf('%064x',1)),'qa','older','1','Public','withdrawn');",
            )?;
            let db = catalogs.library(&second)?;
            seed(&db)?;
        }
        for id in [&first, &second] {
            super::super::store(&catalogs, Some((id.clone(), 0, json!({
                "id":id, "roots":[1], "shallow":[1], "picks":[format!("{:064x}",1)],
                "edits":{(format!("{:064x}",1)):{"flag":"精选"}}
            }))))?;
        }
        catalogs.library(&first)?.execute_batch(
            "DROP TABLE semantic_resume; PRAGMA user_version=7;",
        )?;
        let paths = [
            catalogs.data_path().join(&first).join("catalog.sqlite"),
            catalogs.data_path().join(&second).join("catalog.sqlite"),
            catalogs.data_path().join("studio.sqlite"),
        ];
        let bytes: Vec<_> = paths.iter().map(fs::read).collect::<std::io::Result<_>>()?;
        let expected = ReviewSummary {
            studio_revision: Some(1), studio_picks: 1, legacy_picks: 1,
            legacy_rejections: 1, conflicts: 1, legacy_outside_scope: 1,
            legacy_drafts: 1, legacy_publication_entries: 1,
        };
        assert_eq!(inspect(&catalogs, &first)?, expected);
        assert_eq!(inspect(&catalogs, &second)?, ReviewSummary {
            studio_revision: Some(1), studio_picks: 1, ..Default::default()
        });
        drop(catalogs);
        let reopened = Catalogs::new(temp.path().into())?;
        assert_eq!(inspect(&reopened, &first)?, expected);
        for (path, before) in paths.iter().zip(bytes) {
            assert_eq!(fs::read(path)?, before);
        }
        Ok(())
    }
}
