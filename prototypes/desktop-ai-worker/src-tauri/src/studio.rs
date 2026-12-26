use crate::catalog::{Catalogs, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::Value;
use std::time::Duration;
use tauri::State;
use uuid::Uuid;

#[path = "studio_legacy.rs"]
mod legacy;

#[tauri::command]
pub async fn studio_legacy_review(
    state: State<'_, Catalogs>,
    library: String,
) -> std::result::Result<legacy::ReviewSummary, String> {
    let catalogs = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        legacy::inspect(&catalogs, &library).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn shared_table(db: &Connection) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='shared_albums' AND type='table')",
        [],
        |row| row.get(0),
    )
}

// New album IDs resolve only through an existing Studio row, never from client input.
// Legacy callers continue to address their catalog directly.
pub(crate) fn catalog_id(catalogs: &Catalogs, album: &str) -> Result<String> {
    let path = catalogs.data_path().join("studio.sqlite");
    if path.try_exists()? {
        let db = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        if shared_table(&db)? {
            if let Some(library) = db
                .query_row(
                    "SELECT library FROM shared_albums WHERE album=?1",
                    [album],
                    |r| r.get(0),
                )
                .optional()?
            {
                return Ok(library);
            }
        }
    }
    Ok(album.to_owned())
}

fn store(catalogs: &Catalogs, update: Option<(String, i64, Value)>) -> Result<Vec<Value>> {
    let path = catalogs.data_path().join("studio.sqlite");
    let mut db = Connection::open(&path)?;
    db.busy_timeout(Duration::from_secs(3))?;
    db.execute_batch(include_str!("../migrations/studio-001.sql"))?;
    if let Some((id, revision, body)) = update {
        if body["id"] != id {
            return Err("影集身份不匹配".into());
        }
        let changed = if let Some(library) = body.get("libraryId") {
            let library = library.as_str().ok_or("图库身份不匹配")?;
            catalogs.inspect_library(library)?;
            if id == library
                || Uuid::parse_str(&id)?.to_string() != id
                || catalogs
                    .profile()?
                    .libraries
                    .iter()
                    .any(|entry| entry.id == id)
            {
                return Err("影集身份冲突".into());
            }
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if !shared_table(&tx)? {
                if revision != 0 {
                    return Err("影集尚未创建".into());
                }
                let version = tx.pragma_query_value(None, "user_version", |r| r.get(0))?;
                crate::migration::backup_database(&path, version, "studio-before-shared-albums")?;
                tx.execute_batch(include_str!("../migrations/studio-002.sql"))?;
            }
            if tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM albums WHERE library=?1)",
                [&id],
                |r| r.get::<_, bool>(0),
            )? {
                return Err("影集身份冲突".into());
            }
            let body = body.to_string();
            let changed = if revision == 0 {
                let inserted = tx.execute(
                    "INSERT OR IGNORE INTO shared_albums VALUES(?1,?2,1,?3)",
                    params![id, library, body],
                )?;
                if inserted == 1 || tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM shared_albums WHERE album=?1 AND library=?2 AND revision=1 AND body=?3)",
                    params![id, library, body],
                    |r| r.get::<_, bool>(0),
                )? { 1 } else { 0 }
            } else {
                tx.execute(
                    "UPDATE shared_albums SET revision=revision+1,body=?1 WHERE album=?2 AND library=?3 AND revision=?4",
                    params![body, id, library, revision],
                )?
            };
            tx.commit()?;
            changed
        } else if revision == 0 {
            catalogs.library(&id)?;
            db.execute(
                "INSERT OR IGNORE INTO albums VALUES(?1,1,?2)",
                params![id, body.to_string()],
            )?
        } else {
            catalogs.library(&id)?;
            db.execute(
                "UPDATE albums SET revision=revision+1,body=?1 WHERE library=?2 AND revision=?3",
                params![body.to_string(), id, revision],
            )?
        };
        if changed != 1 {
            return Err("另一窗口已修改此影集，请先保留当前编辑再重新打开".into());
        }
        crate::telemetry::event("Workflow", "save", "ok", None, None, 0);
        return Ok(vec![]);
    }
    let mut stmt = db.prepare(if shared_table(&db)? {
        "SELECT revision,body FROM albums UNION ALL SELECT revision,body FROM shared_albums"
    } else {
        "SELECT revision,body FROM albums"
    })?;
    let mut result = vec![];
    for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
        let (revision, body) = row?;
        let mut value: Value = serde_json::from_str(&body)?;
        value["revision"] = revision.into();
        result.push(value);
    }
    Ok(result)
}

#[tauri::command]
pub async fn studio_albums(
    state: State<'_, Catalogs>,
    update: Option<(String, i64, Value)>,
    delete_draft: Option<(String, i64)>,
) -> std::result::Result<Vec<Value>, String> {
    let catalogs = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some((id, revision)) = delete_draft {
            if update.is_some() {
                return Err("不能同时保存和删除工作稿".into());
            }
            delete_shared_draft(&catalogs, &id, revision).map_err(|error| error.to_string())?;
            return Ok(vec![]);
        }
        store(&catalogs, update).map_err(|error| error.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn delete_shared_draft(catalogs: &Catalogs, id: &str, revision: i64) -> Result<()> {
    let db = Connection::open_with_flags(
        catalogs.data_path().join("studio.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.busy_timeout(Duration::from_secs(3))?;
    if !shared_table(&db)? || db.execute(
        "DELETE FROM shared_albums WHERE album=?1 AND revision=?2",
        params![id, revision],
    )? != 1 {
        return Err("工作稿不存在或已在另一窗口修改。请重新打开后确认。".into());
    }
    Ok(())
}

#[test]
fn stale_writes_do_not_replace_album() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let catalogs = Catalogs::new(dir.path().to_owned())?;
    let id = catalogs.create("studio")?;
    let save = |rev, title| {
        store(
            &catalogs,
            Some((id.clone(), rev, serde_json::json!({"id":id,"title":title}))),
        )
    };
    save(0, "one")?;
    save(1, "two")?;
    assert!(save(1, "stale").is_err());
    assert_eq!(store(&catalogs, None)?[0]["title"], "two");
    Ok(())
}

#[test]
fn deleting_shared_draft_preserves_other_drafts_and_catalog() -> Result<()> {
    use serde_json::json;
    let dir = tempfile::tempdir()?;
    let catalogs = Catalogs::new(dir.path().to_owned())?;
    let library = catalogs.create("source")?;
    let id = Uuid::new_v4().to_string();
    let survivor = Uuid::new_v4().to_string();
    for (draft, source) in [(&library, None), (&id, Some(&library)), (&survivor, Some(&library))] {
        let mut body = json!({"id": draft, "title": draft, "picks": ["independent"]});
        if let Some(source) = source {
            body["libraryId"] = json!(source);
        } else {
            body["classificationReview"] = json!({"content":{"reject":["toy"]}});
        }
        store(&catalogs, Some((draft.clone(), 0, body)))?;
    }
    let catalog = catalogs.data_path().join(&library).join("catalog.sqlite");
    let before = std::fs::read(&catalog)?;
    assert!(delete_shared_draft(&catalogs, &library, 1).is_err());
    assert!(delete_shared_draft(&catalogs, &id, 2).is_err());
    delete_shared_draft(&catalogs, &id, 1)?;
    assert!(delete_shared_draft(&catalogs, &id, 1).is_err());
    let rows = store(&catalogs, None)?;
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().any(|row| row["id"] == library &&
        row["classificationReview"]["content"]["reject"][0] == "toy"));
    assert!(rows.iter().any(|row| row["id"] == survivor && row["picks"] == json!(["independent"])));
    assert_eq!(std::fs::read(catalog)?, before);
    Ok(())
}

#[test]
fn shared_album_backup_retry_and_legacy_compatibility() -> Result<()> {
    use serde_json::json;
    let dir = tempfile::tempdir()?;
    let catalogs = Catalogs::new(dir.path().to_owned())?;
    let library = catalogs.create("studio")?;
    let other = catalogs.create("other")?;
    let id = Uuid::new_v4().to_string();
    let original = json!({"id":library,"title":"legacy","picks":["same"]});
    let shared = json!({"id":id,"libraryId":library,"title":"new","picks":[]});
    store(&catalogs, Some((library.clone(), 0, original.clone())))?;
    let path = catalogs.data_path().join("studio.sqlite");
    let old = Connection::open(&path)?;
    let missing = Uuid::new_v4().to_string();
    let invalid = json!({"id":id,"libraryId":missing});
    assert!(store(&catalogs, Some((id.clone(), 0, invalid))).is_err());
    assert!(!shared_table(&old)?);

    let save = |revision, body| store(&catalogs, Some((id.clone(), revision, body)));
    save(0, shared.clone())?;
    save(0, shared.clone())?;
    assert_eq!(catalog_id(&catalogs, &id)?, library);
    assert!(save(0, json!({"id":id,"libraryId":library,"title":"conflict"})).is_err());
    assert!(save(1, json!({"id":id,"libraryId":other})).is_err());
    let selected = json!({"id":id,"libraryId":library,"title":"new","picks":["same"]});
    save(1, selected.clone())?;
    assert!(save(1, shared).is_err());

    let backups: Vec<_> = std::fs::read_dir(catalogs.data_path())?
        .filter_map(|entry| entry.ok())
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("studio-before-shared-albums-")
        })
        .collect();
    assert_eq!(backups.len(), 1);
    let backup = Connection::open(backups[0].path())?;
    assert!(!shared_table(&backup)?);
    assert_eq!(
        backup.query_row("SELECT body FROM albums", [], |r| r.get::<_, String>(0))?,
        original.to_string()
    );

    // The Sprint 07 commands continue using the original schema, user_version and row.
    old.execute_batch(include_str!("../migrations/studio-001.sql"))?;
    assert_eq!(
        old.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))?,
        0
    );
    assert_eq!(
        old.query_row("SELECT body FROM albums", [], |r| r.get::<_, String>(0))?,
        original.to_string()
    );
    assert_eq!(
        old.execute(
            "UPDATE albums SET revision=revision+1 WHERE library=?1 AND revision=1",
            [&library]
        )?,
        1
    );

    let reopened = Catalogs::new(dir.path().to_owned())?;
    let rows = store(&reopened, None)?;
    assert_eq!(rows.len(), 2);
    for mut row in rows {
        assert_eq!(
            row.as_object_mut().unwrap().remove("revision"),
            Some(json!(2))
        );
        if row["id"] == id {
            assert_eq!(row, selected);
        } else {
            assert_eq!(row, original);
        }
    }
    Ok(())
}
