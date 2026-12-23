use crate::catalog::Result;
use rusqlite::{backup::Backup, Connection, OpenFlags, TransactionBehavior};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

pub const VERSION: u32 = 8;
const SEMANTIC_RESUME: &str = include_str!("../migrations/library-008.sql");
const HISTORY: &str = include_str!("../migrations/library-007.sql");
const TARGETS: &str = include_str!("../migrations/library-006.sql");
const SEMANTIC: &str = include_str!("../migrations/library-005.sql");
const DISCOVERY: &str = include_str!("../migrations/library-004.sql");
const WORKFLOW: &str = include_str!("../migrations/library-003.sql");
const UPGRADE: &str = include_str!("../migrations/library-002.sql");

pub fn create(db: &mut Connection, id: &str) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(include_str!("../migrations/library-001.sql"))?;
    tx.execute("INSERT INTO catalog_identity VALUES (?1)", [id])?;
    tx.execute_batch(UPGRADE)?;
    tx.execute_batch(WORKFLOW)?;
    tx.execute_batch(DISCOVERY)?;
    tx.execute_batch(SEMANTIC)?;
    tx.execute_batch(TARGETS)?;
    tx.execute_batch(HISTORY)?;
    tx.execute_batch(SEMANTIC_RESUME)?;
    tx.commit()?;
    Ok(())
}

pub fn upgrade(db: &mut Connection, path: &Path) -> Result<()> {
    if version(db)? != VERSION {
        upgrade_with(db, path, SEMANTIC_RESUME)?;
    }
    Ok(())
}

fn upgrade_with(db: &mut Connection, path: &Path, sql: &str) -> Result<()> {
    // Block writers while a separate read connection backs up the committed pre-migration snapshot.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    match version(&tx)? {
        VERSION => {}
        old @ (1..=7) => {
            backup_catalog(path, old)?;
            if old == 1 {
                tx.execute_batch(UPGRADE)?;
            }
            if old < 3 {
                tx.execute_batch(WORKFLOW)?;
            }
            if old < 4 {
                tx.execute_batch(DISCOVERY)?;
                for table in ["photos", "pending"] {
                    let mut read = tx.prepare(&format!(
                        "SELECT rowid,path,fingerprint FROM {table} ORDER BY rowid"
                    ))?;
                    let mut rows = read.query([])?;
                    let mut write = tx.prepare(&format!(
                        "UPDATE {table} SET modified=?1,filename=?2 WHERE rowid=?3"
                    ))?;
                    while let Some(row) = rows.next()? {
                        let path: String = row.get(1)?;
                        let fingerprint: Option<String> = row.get(2)?;
                        write.execute(rusqlite::params![
                            crate::scan::modified_seconds(fingerprint.as_deref()),
                            crate::scan::basename(&path),
                            row.get::<_, i64>(0)?
                        ])?;
                    }
                }
            }
            if old < 5 { tx.execute_batch(SEMANTIC)?; }
            if old < 6 { tx.execute_batch(TARGETS)?; }
            if old < 7 { tx.execute_batch(HISTORY)?; }
            tx.execute_batch(sql)?;
            if version(&tx)? != VERSION {
                return Err("图库迁移未到达目标版本".into());
            }
        }
        _ => return Err("不支持的图库数据库版本".into()),
    }
    tx.commit()?;
    Ok(())
}

fn version(db: &Connection) -> rusqlite::Result<u32> {
    db.pragma_query_value(None, "user_version", |row| row.get(0))
}

fn backup_catalog(path: &Path, old: u32) -> Result<PathBuf> {
    backup_database(path, old, &format!("catalog-v{old}-before-p2"))
}

pub(crate) fn backup_database(path: &Path, old: u32, prefix: &str) -> Result<PathBuf> {
    let directory = path.parent().ok_or("图库路径没有父目录")?;
    let name = format!("{prefix}-{}", Uuid::new_v4());
    let partial = directory.join(format!("{name}.partial"));
    let destination = directory.join(format!("{name}.sqlite"));
    let result = copy_database(path, &partial, old).and_then(|()| {
        fs::rename(&partial, &destination)?;
        Ok(())
    });
    if result.is_err() {
        let _ = fs::remove_file(&partial);
    }
    result?;
    Ok(destination)
}

pub(crate) fn copy_database(path: &Path, destination: &Path, old: u32) -> Result<()> {
    drop(fs::OpenOptions::new().write(true).create_new(true).open(destination)?);
    let source = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    let mut copy = Connection::open_with_flags(
        destination,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    Backup::new(&source, &mut copy)?.run_to_completion(128, Duration::from_millis(5), None)?;
    let integrity: String = copy.pragma_query_value(None, "quick_check", |r| r.get(0))?;
    if integrity != "ok" || version(&copy)? != old {
        return Err("图库迁移备份校验失败".into());
    }
    // A backup can inherit WAL mode. Store a self-contained database before renaming.
    let mode: String =
        copy.pragma_update_and_check(None, "journal_mode", "DELETE", |r| r.get(0))?;
    if mode != "delete" {
        return Err("无法将图库备份整理为独立文件".into());
    }
    copy.close().map_err(|(_, err)| err)?;
    fs::OpenOptions::new()
        .write(true)
        .open(destination)?
        .sync_all()?;
    Ok(())
}

#[cfg(test)]
#[path = "migration_tests.rs"]
mod tests;
