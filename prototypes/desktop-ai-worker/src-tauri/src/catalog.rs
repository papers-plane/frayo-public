use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Clone)]
pub struct Catalogs {
    data: PathBuf,
    pub(crate) preview_cache: Arc<Mutex<Option<crate::thumbnails::cache::Cache>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySummary {
    pub id: String,
    pub name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub libraries: Vec<LibrarySummary>,
    pub active_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootSummary {
    pub id: i64,
    pub path: String,
    pub status: String,
    pub message: Option<String>,
    pub scanned: i64,
    pub present: i64,
    pub invalid: i64,
    pub unavailable: i64,
    pub missing: i64,
    pub available: i64,
    pub historical: i64,
    pub skipped: i64,
}

impl Catalogs {
    pub fn new(data: PathBuf) -> Result<Self> {
        fs::create_dir_all(&data)?;
        Ok(Self {
            data: fs::canonicalize(data)?,
            preview_cache: Arc::default(),
        })
    }

    pub fn data_path(&self) -> &Path {
        &self.data
    }

    fn profile_db(&self) -> Result<Connection> {
        let mut db = connect(&self.data.join("libraries.sqlite"), true)?;
        migrate(&mut db, include_str!("../migrations/profile-001.sql"), None)?;
        Ok(db)
    }

    pub fn profile(&self) -> Result<Profile> {
        let db = self.profile_db()?;
        let mut query = db.prepare("SELECT id,name FROM libraries ORDER BY rowid")?;
        let libraries = query
            .query_map([], |row| {
                Ok(LibrarySummary {
                    id: row.get(0)?,
                    name: row.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let active_id = db
            .query_row("SELECT library_id FROM selection", [], |row| row.get(0))
            .optional()?;
        Ok(Profile {
            libraries,
            active_id,
        })
    }

    pub fn create(&self, name: &str) -> Result<String> {
        let name = library_name(name)?;
        let id = Uuid::new_v4().to_string();
        let mut profile = self.profile_db()?;
        let directory = self.data.join(&id);
        fs::create_dir(&directory)?;
        let mut db = connect(&directory.join("catalog.sqlite"), true)?;
        crate::migration::create(&mut db, &id)?;
        let transaction = profile.transaction()?;
        transaction.execute("INSERT INTO libraries VALUES (?1,?2)", params![id, name])?;
        transaction.execute(
            "INSERT INTO selection VALUES (1,?1) ON CONFLICT DO NOTHING",
            [&id],
        )?;
        transaction.commit()?;
        Ok(id)
    }

    pub fn rename(&self, id: &str, name: &str) -> Result<()> {
        let changed = self.profile_db()?.execute(
            "UPDATE libraries SET name=?1 WHERE id=?2",
            params![library_name(name)?, id],
        )?;
        if changed != 1 {
            return Err("图库不存在".into());
        }
        Ok(())
    }

    pub fn select(&self, id: &str) -> Result<()> {
        self.library(id)?;
        self.profile_db()?.execute(
            "INSERT INTO selection VALUES (1,?1) ON CONFLICT(singleton) DO UPDATE SET library_id=excluded.library_id",
            [id],
        )?;
        Ok(())
    }

    pub fn library(&self, id: &str) -> Result<Connection> {
        let path = self.library_path(&self.profile_db()?, id)?;
        let mut db = connect(&path, false)?;
        Self::check_library_identity(&db, id)?;
        crate::migration::upgrade(&mut db, &path)?;
        Ok(db)
    }

    pub fn inspect_library(&self, id: &str) -> Result<Connection> {
        let profile = open_read_only(&self.data.join("libraries.sqlite"))?;
        let path = self.library_path(&profile, id)?;
        let db = open_read_only(&path)?;
        Self::check_library_identity(&db, id)?;
        Ok(db)
    }

    fn library_path(&self, profile: &Connection, id: &str) -> Result<PathBuf> {
        let canonical = Uuid::parse_str(id)?.to_string();
        if canonical != id
            || !profile.query_row(
                "SELECT EXISTS(SELECT 1 FROM libraries WHERE id=?1)",
                [id],
                |row| row.get::<_, bool>(0),
            )?
        {
            return Err("图库不存在".into());
        }
        let path = self.data.join(id).join("catalog.sqlite");
        if fs::canonicalize(&path)? != path {
            return Err("图库数据库路径异常".into());
        }
        Ok(path)
    }

    fn check_library_identity(db: &Connection, id: &str) -> Result<()> {
        if db.query_row("SELECT id FROM catalog_identity", [], |row| {
            row.get::<_, String>(0)
        })? != id
        {
            return Err("图库数据库身份或版本不匹配".into());
        }
        Ok(())
    }

    pub fn bind(&self, id: &str, paths: Vec<PathBuf>) -> Result<()> {
        let plan = paths.into_iter().map(|path| {
            crate::scan::root_identity(&path).map(|(p, id)| (p, id, 0))
        }).collect::<std::io::Result<Vec<_>>>()?;
        self.bind_confirmed(id, plan)
    }

    pub fn bind_confirmed(&self, id: &str, plan: Vec<(PathBuf, String, usize)>) -> Result<()> {
        let roots = plan.into_iter()
            .map(|(path, expected, _)| -> Result<_> {
                let (root, identity) = crate::scan::root_identity(&path)?;
                if root != path || identity != expected {
                    return Err("目录身份已改变".into());
                }
                if root.starts_with(&self.data) || self.data.starts_with(&root) {
                    return Err("照片来源不能与应用数据目录重叠".into());
                }
                let path = root.to_str().ok_or("目录名不能表示为 Unicode")?;
                Ok((path.to_owned(), identity))
            })
            .collect::<Result<Vec<_>>>()?;
        let mut db = self.library(id)?;
        let transaction = db.transaction()?;
        for (path, identity) in roots {
            let changed = transaction.execute(
                "INSERT INTO roots(path,identity) VALUES(?1,?2)
                 ON CONFLICT(path) DO UPDATE SET bound=1 WHERE roots.identity=excluded.identity",
                params![path, identity],
            )?;
            if changed != 1 {
                return Err("此路径已绑定到另一个目录身份".into());
            }
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn unbind(&self, id: &str, root: i64) -> Result<()> {
        let changed = self.library(id)?.execute(
            "UPDATE roots SET bound=0,status='paused',attempt=attempt+1 WHERE id=?1 AND bound=1",
            [root],
        )?;
        if changed != 1 {
            return Err("来源不存在".into());
        }
        Ok(())
    }

    pub fn roots(&self, id: &str) -> Result<Vec<RootSummary>> {
        self.roots_in_scope(id, None)
    }

    pub fn roots_in_scope(&self, id: &str, scope: Option<&[i64]>) -> Result<Vec<RootSummary>> {
        let db = self.library(id)?;
        let scope = scope.map(serde_json::to_string).transpose()?;
        // An identity absent everywhere in scope is counted once. Unreadable
        // files and offline snapshots remain uncertain, not confirmed losses.
        let mut query = db.prepare(
            "WITH sources AS (
                SELECT * FROM roots WHERE bound=1 AND
                  (?1 IS NULL OR id IN (SELECT value FROM json_each(?1)))
             ), known AS (
                SELECT a.sha256 FROM sources s JOIN photos p ON p.root_id=s.id
                JOIN analysis a ON a.id=p.analysis_id
                WHERE p.state IN ('valid','unavailable') AND a.sha256 IS NOT NULL
             ), history AS (
                SELECT h.* FROM photo_history h JOIN sources s ON s.id=h.root_id
                WHERE NOT EXISTS (
                  SELECT 1 FROM photos p JOIN analysis a ON a.id=p.analysis_id
                  WHERE p.root_id=h.root_id AND p.path=h.path AND p.state IN ('valid','unavailable')
                  AND a.sha256=h.sha256)
             ), absent AS (
                SELECT min(root_id) AS owner FROM history
                WHERE sha256 NOT IN (SELECT sha256 FROM known) GROUP BY sha256
             )
             SELECT r.id,r.path,r.status,r.message,
              (SELECT count(*) FROM pending WHERE root_id=r.id AND attempt=r.attempt),
              coalesce(sum(p.state='valid'),0),coalesce(sum(p.state='invalid'),0),
              coalesce(sum(p.state='unavailable'),0),(SELECT count(*) FROM absent WHERE owner=r.id),r.skipped,
              count(DISTINCT CASE WHEN p.state='valid' AND r.status!='offline' THEN a.sha256 END),
              (SELECT count(*) FROM history WHERE root_id=r.id)
             FROM sources r LEFT JOIN photos p ON p.root_id=r.id LEFT JOIN analysis a ON a.id=p.analysis_id
             GROUP BY r.id ORDER BY r.id",
        )?;
        let rows = query
            .query_map([scope], |r| {
                Ok(RootSummary {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    status: r.get(2)?,
                    message: r.get(3)?,
                    scanned: r.get(4)?,
                    present: r.get(5)?,
                    invalid: r.get(6)?,
                    unavailable: r.get(7)?,
                    missing: r.get(8)?,
                    skipped: r.get(9)?,
                    available: r.get(10)?,
                    historical: r.get(11)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }
}

fn library_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err("图库名称须为 1 至 80 个可显示字符".into());
    }
    Ok(name)
}

pub fn open_read_only(path: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.busy_timeout(Duration::from_secs(5))?;
    Ok(db)
}

fn connect(path: &Path, create: bool) -> Result<Connection> {
    let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW;
    if create {
        flags |= OpenFlags::SQLITE_OPEN_CREATE;
    }
    let db = Connection::open_with_flags(path, flags)?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.pragma_update(None, "foreign_keys", "ON")?;
    Ok(db)
}

fn migrate(db: &mut Connection, sql: &str, identity: Option<&str>) -> Result<()> {
    let transaction = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    match transaction.pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0))? {
        0 => {
            transaction.execute_batch(sql)?;
            if let Some(id) = identity {
                transaction.execute("INSERT INTO catalog_identity VALUES (?1)", [id])?;
            }
        }
        1 => {}
        _ => return Err("不支持的 SQLite 架构版本".into()),
    }
    transaction.commit()?;
    Ok(())
}
