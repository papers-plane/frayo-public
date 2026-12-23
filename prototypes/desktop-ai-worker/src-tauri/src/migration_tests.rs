use super::*;
use crate::catalog::Catalogs;

fn old_catalog(path: &Path, id: &str) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.pragma_update(None, "journal_mode", "WAL")?;
    db.execute_batch(include_str!("../migrations/library-001.sql"))?;
    db.execute("INSERT INTO catalog_identity VALUES (?1)", [id])?;
    db.execute_batch(
        "INSERT INTO roots(id,path,identity,attempt,status) VALUES(1,'source','win-id',4,'paused');
         INSERT INTO photos(root_id,path,state) VALUES(1,'before.jpg','valid');
         INSERT INTO pending(root_id,path,state,attempt) VALUES(1,'next.jpg','valid',4);",
    )?;
    Ok(db)
}

fn assert_old_data(db: &Connection) -> Result<()> {
    assert_eq!(
        db.query_row("SELECT path FROM roots", [], |r| r.get::<_, String>(0))?,
        "source"
    );
    assert_eq!(
        db.query_row("SELECT path FROM photos", [], |r| r.get::<_, String>(0))?,
        "before.jpg"
    );
    assert_eq!(
        db.query_row("SELECT attempt FROM pending", [], |r| r.get::<_, i64>(0))?,
        4
    );
    Ok(())
}

fn backups(path: &Path) -> Result<Vec<PathBuf>> {
    let mut paths = Vec::new();
    for entry in fs::read_dir(path.parent().unwrap())? {
        let path = entry?.path();
        if path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("catalog-v1-before-p2-")
            && path
                .extension()
                .is_some_and(|extension| extension == "sqlite")
        {
            paths.push(path);
        }
    }
    Ok(paths)
}

#[test]
fn opening_old_library_backs_up_wal_and_preserves_bindings_and_checkpoint() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("catalog.sqlite");
    let mut db = old_catalog(&path, "legacy")?;
    upgrade(&mut db, &path)?;
    assert_eq!(version(&db)?, VERSION);
    assert_old_data(&db)?;
    let backups = backups(&path)?;
    assert_eq!(backups.len(), 1);
    let copy = Connection::open_with_flags(&backups[0], OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    assert_eq!(version(&copy)?, 1);
    assert_old_data(&copy)?;
    Ok(())
}

#[test]
fn failed_upgrade_rolls_back_ddl_keeps_backup_and_can_retry() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("catalog.sqlite");
    let mut db = old_catalog(&path, "legacy")?;
    assert!(upgrade_with(
        &mut db,
        &path,
        "ALTER TABLE photos ADD COLUMN temporary INTEGER; UPDATE roots SET path=NULL;"
    )
    .is_err());
    assert_eq!(version(&db)?, 1);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM pragma_table_info('photos') WHERE name='temporary'",
            [],
            |r| r.get::<_, i64>(0)
        )?,
        0
    );
    assert_old_data(&db)?;
    assert_eq!(backups(&path)?.len(), 1);
    upgrade(&mut db, &path)?;
    assert_eq!(backups(&path)?.len(), 2);
    assert_old_data(&db)?;
    Ok(())
}

#[test]
fn failed_backup_blocks_migration_before_schema_changes() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("catalog.sqlite");
    let mut db = old_catalog(&path, "legacy")?;
    let missing_destination = temp.path().join("absent").join("catalog.sqlite");
    assert!(upgrade(&mut db, &missing_destination).is_err());
    assert_eq!(version(&db)?, 1);
    assert_old_data(&db)?;
    assert!(backups(&path)?.is_empty());
    Ok(())
}

#[test]
fn new_catalogs_are_independent_and_need_no_upgrade_backup() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let catalogs = Catalogs::new(temp.path().to_path_buf())?;
    let first = catalogs.create("第一")?;
    let second = catalogs.create("第二")?;
    assert_eq!(version(&catalogs.library(&first)?)?, VERSION);
    assert_eq!(version(&catalogs.library(&second)?)?, VERSION);
    assert!(backups(&temp.path().join(first).join("catalog.sqlite"))?.is_empty());
    assert!(backups(&temp.path().join(second).join("catalog.sqlite"))?.is_empty());
    Ok(())
}

#[test]
fn registered_v1_catalog_is_migrated_on_real_library_open() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let catalogs = Catalogs::new(temp.path().to_path_buf())?;
    let existing_id = Uuid::new_v4().to_string();
    let second_id = catalogs.create("独立图库")?;
    let profile = Connection::open(temp.path().join("libraries.sqlite"))?;
    profile.execute("INSERT INTO libraries VALUES (?1,'旧图库')", [&existing_id])?;
    let directory = temp.path().join(&existing_id);
    fs::create_dir(&directory)?;
    let path = directory.join("catalog.sqlite");
    let legacy = old_catalog(&path, &existing_id)?;
    let upgraded = catalogs.library(&existing_id)?;
    assert_eq!(version(&upgraded)?, VERSION);
    assert_old_data(&upgraded)?;
    assert_eq!(backups(&path)?.len(), 1);
    assert_eq!(version(&legacy)?, VERSION);
    assert!(catalogs.roots(&second_id)?.is_empty());
    Ok(())
}

#[test]
fn v2_backup_restores_historical_content_without_admitting_it() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("catalog.sqlite");
    let mut db = old_catalog(&path, "legacy")?;
    db.execute_batch(UPGRADE)?;
    db.execute_batch(
        "INSERT INTO analysis(id,cache_key,scan_tag,sha256,exif_state,perceptual_state)
        VALUES(1,'old','old',randomblob(32),'missing','limited');
        UPDATE photos SET analysis_id=1;",
    )?;
    upgrade(&mut db, &path)?;
    assert_eq!(
        db.query_row("SELECT inbox FROM review", [], |r| r.get::<_, i64>(0))?,
        0
    );
    let backup = fs::read_dir(temp.path())?
        .filter_map(|e| e.ok())
        .find(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("catalog-v2-before-p2-")
        })
        .unwrap();
    let restore = temp.path().join("restored.sqlite");
    fs::copy(backup.path(), &restore)?;
    let restored = Connection::open(restore)?;
    assert_eq!(version(&restored)?, 2);
    assert_old_data(&restored)?;
    Ok(())
}

#[test]
fn v3_discovery_upgrade_keeps_unknown_import_time_and_verified_backup() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("catalog.sqlite");
    let mut db = old_catalog(&path, "legacy")?;
    db.execute_batch(UPGRADE)?;
    db.execute_batch(WORKFLOW)?;
    db.execute(
        "UPDATE photos SET fingerprint='1:2:3:100:1700000000123456789'",
        [],
    )?;
    upgrade(&mut db, &path)?;
    let times = db.query_row("SELECT modified,imported FROM photos", [], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?))
    })?;
    assert_eq!(times, (1700000000, None));
    let backup = fs::read_dir(temp.path())?
        .filter_map(|e| e.ok())
        .find(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("catalog-v3-before-p2-")
        })
        .unwrap();
    let restored = Connection::open_with_flags(backup.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    assert_eq!(version(&restored)?, 3);
    assert_old_data(&restored)?;
    Ok(())
}

#[test]
fn v5_draft_targets_keep_legacy_rows_and_track_audience_changes() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("catalog.sqlite");
    let mut db = old_catalog(&path, "legacy")?;
    for sql in [UPGRADE, WORKFLOW, DISCOVERY, SEMANTIC] {
        db.execute_batch(sql)?;
    }
    db.execute_batch(
        "INSERT INTO review(sha) VALUES(zeroblob(32));
        INSERT INTO drafts(sha,site,gallery,audience,gps,exif)
        VALUES(zeroblob(32),'legacy','same','Friends','strip','strip');",
    )?;
    upgrade(&mut db, &path)?;
    assert_eq!(
        db.query_row("SELECT origin FROM drafts", [], |r| r.get::<_, String>(0))?,
        ""
    );
    db.execute_batch("INSERT INTO drafts(sha,site,gallery,audience,gps,exif,origin,account,binding)
        SELECT sha,site,gallery,audience,gps,exif,'https://example.invalid','owner','binding' FROM drafts;
        UPDATE drafts SET audience='Public' WHERE origin<>'';")?;
    let change = db.query_row(
        "SELECT old_audience,new_audience FROM draft_audience_history",
        [],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    )?;
    assert_eq!(change, ("Friends".into(), "Public".into()));
    let backup = fs::read_dir(temp.path())?
        .filter_map(|entry| entry.ok())
        .find(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("catalog-v5-before-p2-")
        })
        .expect("v5 pre-migration backup");
    let restored = Connection::open_with_flags(backup.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    assert_eq!(version(&restored)?, 5);
    assert_eq!(
        restored.query_row("SELECT audience FROM drafts", [], |r| r.get::<_, String>(0))?,
        "Friends"
    );
    Ok(())
}

#[test]
fn upgrade_v6_recovers_old_missing_locations_once() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("catalog.sqlite");
    let mut db = old_catalog(&path, "legacy")?;
    for sql in [UPGRADE, WORKFLOW, DISCOVERY, SEMANTIC, TARGETS] {
        db.execute_batch(sql)?;
    }
    db.execute_batch(
        "INSERT INTO analysis(id,cache_key,scan_tag,sha256,exif_state,perceptual_state)
         VALUES(1,'test','test',zeroblob(32),'missing','limited');
         UPDATE photos SET state='missing', analysis_id=1;",
    )?;
    upgrade(&mut db, &path)?;
    upgrade(&mut db, &path)?;
    assert_eq!(version(&db)?, VERSION);
    let count: i64 = db.query_row("SELECT count(*) FROM photo_history", [], |r| r.get(0))?;
    assert_eq!(count, 1);
    Ok(())
}

#[test]
fn linked_sqlite_has_wal_page_size_fix() -> Result<()> {
    let db = Connection::open_in_memory()?;
    let runtime: String = db.query_row("SELECT sqlite_version()", [], |row| row.get(0))?;
    assert_eq!(runtime, rusqlite::version());
    assert!(rusqlite::version_number() >= 3_054_000, "SQLite {runtime}");
    println!("linked SQLite {runtime}");
    Ok(())
}

#[test]
fn interrupted_wal_preserves_only_committed_rows() -> Result<()> {
    // Exit the child without running destructors so the parent must replay the WAL.
    const CHILD: &str = "FRAYO_TEST_FRESH_WAL_DIRECTORY";
    if let Some(directory) = std::env::var_os(CHILD) {
        let path = PathBuf::from(directory).join("interrupted.sqlite");
        std::fs::File::create_new(&path)?;
        let db = Connection::open(path)?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE picks(id INTEGER PRIMARY KEY);
             INSERT INTO picks VALUES(1);
             BEGIN IMMEDIATE;
             INSERT INTO picks VALUES(2);",
        )?;
        std::process::exit(42);
    }
    let temp = tempfile::tempdir()?;
    let status = std::process::Command::new(std::env::current_exe()?)
        .args([
            "--exact",
            concat!(
                module_path!(),
                "::interrupted_wal_preserves_only_committed_rows"
            )
            .split_once("::")
            .unwrap()
            .1,
        ])
        .env(CHILD, temp.path())
        .status()?;
    assert_eq!(status.code(), Some(42));
    assert!(temp.path().join("interrupted.sqlite-wal").is_file());
    let db = Connection::open(temp.path().join("interrupted.sqlite"))?;
    assert_eq!(
        db.query_row("SELECT group_concat(id) FROM picks", [], |r| r
            .get::<_, String>(0))?,
        "1"
    );
    assert_eq!(
        db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))?,
        "ok"
    );
    Ok(())
}
