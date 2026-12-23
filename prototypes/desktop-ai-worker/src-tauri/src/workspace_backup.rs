use crate::catalog::{Catalogs, Result};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

const SELECTED: &str = "selected-recovery";
const RECOVERIES: &str = "recovered-profiles";
const MANIFEST: &str = "frayo-workspace.json";
const FORMAT: u32 = 1;
const PROFILE: &str = "libraries.sqlite";
const STUDIO: &str = "studio.sqlite";

pub struct Profiles {
    base: PathBuf,
    operation: Mutex<()>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataLocation {
    path: String,
    isolated: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Entry {
    file: String,
    sha256: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    format: u32,
    created_at: u64,
    files: Vec<Entry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Completed {
    path: String,
    created_at: u64,
}

impl Profiles {
    pub fn open(base: PathBuf) -> Result<(Self, PathBuf)> {
        fs::create_dir_all(&base)?;
        let base = base.canonicalize()?;
        let marker = base.join(SELECTED);
        let data = if marker.try_exists()? {
            let id = limited_text(&marker, 128)?;
            if id == "default" {
                base.clone()
            } else {
                let expected = base.join(RECOVERIES).join(uuid_name(&id)?);
                if expected.canonicalize()? != expected || !expected.is_dir() {
                    return Err("恢复资料目录已移动或无法读取".into());
                }
                expected
            }
        } else {
            base.clone()
        };
        Ok((
            Self {
                base,
                operation: Mutex::new(()),
            },
            data,
        ))
    }

    fn select(&self, id: &str) -> Result<()> {
        let temporary = self
            .base
            .join(format!("profile-selection-{}.partial", Uuid::new_v4()));
        write_new(&temporary, id.as_bytes())?;
        fs::rename(temporary, self.base.join(SELECTED))?;
        Ok(())
    }
}

fn uuid_name(id: &str) -> Result<&str> {
    if Uuid::parse_str(id)?.to_string() != id {
        return Err("图库标识无效".into());
    }
    Ok(id)
}

fn limited_text(path: &Path, max: u64) -> Result<String> {
    if path.canonicalize()? != path || !path.is_file() || path.metadata()?.len() > max {
        return Err("备份清单或资料路径无效".into());
    }
    let mut value = String::new();
    File::open(path)?.take(max + 1).read_to_string(&mut value)?;
    if value.len() as u64 > max {
        return Err("备份清单过大".into());
    }
    Ok(value)
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

fn open_db(path: &Path, write: bool) -> Result<Connection> {
    if path.canonicalize()? != path || !path.is_file() {
        return Err("备份数据库路径无效".into());
    }
    let mode = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let db = Connection::open_with_flags(path, mode | OpenFlags::SQLITE_OPEN_NOFOLLOW)?;
    db.busy_timeout(Duration::from_secs(3))?;
    Ok(db)
}

fn checksum(path: &Path) -> Result<String> {
    let hash = crate::digests::sha256(&mut File::open(path)?, &AtomicBool::new(false))?;
    Ok(hash.iter().map(|value| format!("{value:02x}")).collect())
}

fn database_list(profile: &Connection) -> Result<Vec<String>> {
    let mut query = profile.prepare("SELECT id FROM libraries ORDER BY id")?;
    let ids = query.query_map([], |row| row.get::<_, String>(0))?;
    let mut files = vec![STUDIO.to_owned(), PROFILE.to_owned()];
    for id in ids {
        files.push(format!("{}/catalog.sqlite", uuid_name(&id?)?));
    }
    Ok(files)
}

fn lock_db(path: &Path) -> Result<Connection> {
    let db = open_db(path, true)?;
    db.execute_batch("BEGIN IMMEDIATE")?;
    Ok(db)
}

fn snapshot(source: &Path, destination: &Path) -> Result<()> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)?;
    }
    let db = open_db(source, false)?;
    let version = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
    crate::migration::copy_database(source, destination, version)
}

fn inspect(folder: &Path) -> Result<Manifest> {
    let manifest: Manifest =
        serde_json::from_str(&limited_text(&folder.join(MANIFEST), 2_000_000)?)?;
    if manifest.format != FORMAT {
        return Err("此安装版本无法恢复这种备份格式".into());
    }
    let profile_entry = manifest
        .files
        .get(1)
        .filter(|entry| entry.file == PROFILE)
        .ok_or("备份缺少图库清单")?;
    let profile = checked_database(folder, profile_entry)?;
    let names = database_list(&profile)?;
    if !manifest.files.iter().map(|entry| &entry.file).eq(&names) {
        return Err("数据库与备份清单不匹配".into());
    }
    for entry in &manifest.files {
        let db = checked_database(folder, entry)?;
        let check: String = db.pragma_query_value(None, "quick_check", |row| row.get(0))?;
        let version: u32 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if check != "ok" {
            return Err("备份数据库完整性校验失败".into());
        }
        let compatible = match entry.file.as_str() {
            STUDIO => {
                db.prepare("SELECT library,revision,body FROM albums")?;
                version == 0
            }
            PROFILE => version == 1,
            file => {
                let identity: String =
                    db.query_row("SELECT id FROM catalog_identity", [], |row| row.get(0))?;
                file == format!("{identity}/catalog.sqlite")
                    && (1..=crate::migration::VERSION).contains(&version)
            }
        };
        if !compatible {
            return Err("备份数据库版本或图库身份不兼容".into());
        }
    }
    Ok(manifest)
}

fn checked_database(folder: &Path, entry: &Entry) -> Result<Connection> {
    // Reject any sidecar before SQLite starts interpreting the standalone snapshot.
    for suffix in ["-wal", "-journal", "-shm"] {
        if folder
            .join(format!("{}{suffix}", entry.file))
            .try_exists()?
        {
            return Err("备份含意外的 SQLite 日志文件".into());
        }
    }
    let path = folder.join(&entry.file);
    if path.canonicalize()? != path || !path.is_file() || checksum(&path)? != entry.sha256 {
        return Err("备份文件的 SHA-256 校验失败".into());
    }
    open_db(&path, false)
}

fn create_backup(
    catalogs: &Catalogs,
    base: &Path,
    destination: &Path,
    progress: impl Fn(String),
) -> Result<Completed> {
    if destination.starts_with(base) {
        return Err("请选择 FRAYO 资料目录以外的备份位置".into());
    }
    let data = catalogs.data_path();
    progress("正在等待工作资料保存…".into());
    // Ensure a blank profile also has a normal, versioned library registry.
    catalogs.profile()?;
    let studio = lock_db(&data.join(STUDIO))?;
    let profile = lock_db(&data.join(PROFILE))?;
    let names = database_list(&profile)?;
    let catalogs_locked = names
        .iter()
        .skip(2)
        .map(|name| lock_db(&data.join(name)))
        .collect::<Result<Vec<_>>>()?;
    let name = format!("FRAYO-{}", Uuid::new_v4());
    let partial = destination.join(format!("{name}.partial"));
    fs::create_dir(&partial)?;
    let completed = destination.join(name);
    let result = (|| -> Result<Completed> {
        for (index, name) in names.iter().enumerate() {
            progress(format!("正在备份数据库 {} / {}", index + 1, names.len()));
            snapshot(&data.join(name), &partial.join(name))?;
        }
        drop((catalogs_locked, profile, studio));
        progress("正在核对备份摘要与数据库完整性…".into());
        let mut manifest = Manifest {
            format: FORMAT,
            created_at: std::time::UNIX_EPOCH.elapsed()?.as_secs(),
            files: vec![],
        };
        for file in names {
            manifest.files.push(Entry {
                sha256: checksum(&partial.join(&file))?,
                file,
            });
        }
        write_new(
            &partial.join(MANIFEST),
            &serde_json::to_vec_pretty(&manifest)?,
        )?;
        inspect(&partial)?;
        fs::rename(&partial, &completed)?;
        Ok(Completed {
            path: display_path(&completed),
            created_at: manifest.created_at,
        })
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&partial);
    }
    result
}

fn restore(profiles: &Profiles, source: &Path, expected: Manifest) -> Result<()> {
    let recovered = profiles.base.join(RECOVERIES);
    fs::create_dir_all(&recovered)?;
    if recovered.canonicalize()? != recovered {
        return Err("恢复资料位置异常".into());
    }
    let id = Uuid::new_v4().to_string();
    let stage = recovered.join(&id);
    fs::create_dir(&stage)?;
    let result = (|| -> Result<()> {
        for entry in &expected.files {
            let file = stage.join(&entry.file);
            fs::create_dir_all(file.parent().ok_or("数据库路径无效")?)?;
            let mut target = OpenOptions::new().write(true).create_new(true).open(file)?;
            std::io::copy(&mut File::open(source.join(&entry.file))?, &mut target)?;
            target.sync_all()?;
        }
        write_new(&stage.join(MANIFEST), &serde_json::to_vec(&expected)?)?;
        inspect(&stage)?;
        profiles.select(&id)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&stage);
    }
    result
}

fn display_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    if let Some(path) = value.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{path}");
    }
    value.strip_prefix(r"\\?\").unwrap_or(&value).to_owned()
}

fn pick_folder(app: &AppHandle, title: &str) -> Result<Option<PathBuf>> {
    app.dialog()
        .file()
        .set_title(title)
        .blocking_pick_folder()
        .map(|path| Ok(path.into_path()?.canonicalize()?))
        .transpose()
}

#[tauri::command]
pub fn workspace_data_location(
    catalogs: State<'_, Catalogs>,
    profiles: State<'_, Profiles>,
) -> DataLocation {
    DataLocation {
        path: display_path(catalogs.data_path()),
        isolated: catalogs.data_path() != profiles.base,
    }
}

#[tauri::command]
pub async fn workspace_backup(
    app: AppHandle,
    catalogs: State<'_, Catalogs>,
    profiles: State<'_, Profiles>,
) -> std::result::Result<Option<Completed>, String> {
    let catalogs = catalogs.inner().clone();
    let base = profiles.base.clone();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let profiles = app.state::<Profiles>();
        let _operation = profiles
            .operation
            .try_lock()
            .map_err(|_| "另一项资料操作正在进行")?;
        pick_folder(&app, "选择 FRAYO 工作资料的备份位置")?
            .map(|folder| {
                create_backup(&catalogs, &base, &folder, |message| {
                    let _ = app.emit("workspace-backup-progress", message);
                })
            })
            .transpose()
    })
    .await
    .map_err(|err| err.to_string())?
    .map_err(|err: Box<dyn std::error::Error + Send + Sync>| err.to_string())
}

#[tauri::command]
pub async fn workspace_restore(app: AppHandle) -> std::result::Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<bool> {
        use tauri::Manager;
        let profiles = app.state::<Profiles>();
        let _operation = profiles.operation.try_lock().map_err(|_| "另一项资料操作正在进行")?;
        let Some(source) = pick_folder(&app, "选择包含 FRAYO 备份清单的文件夹")? else {
            return Ok(false);
        };
        let _ = app.emit("workspace-backup-progress", "正在预检备份摘要和版本…");
        let manifest = inspect(&source)?;
        let confirm = app.dialog().message(format!(
            "已校验 {} 个数据库文件。恢复将创建隔离的工作资料，原有资料保留。下次启动将打开恢复副本。\n\n{}\n\n确认恢复？",
            manifest.files.len(), display_path(&source)
        )).title("确认恢复到隔离资料")
            .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
            .blocking_show();
        if confirm {
            let _ = app.emit("workspace-backup-progress", "正在验证并准备独立恢复副本…");
            restore(&profiles, &source, manifest)?;
        }
        Ok(confirm)
    }).await.map_err(|err| err.to_string())?.map_err(|err| err.to_string())
}

#[tauri::command]
pub fn workspace_select_default(profiles: State<'_, Profiles>) -> std::result::Result<(), String> {
    let _operation = profiles
        .operation
        .try_lock()
        .map_err(|_| "另一项资料操作正在进行")?;
    profiles.select("default").map_err(|err| err.to_string())
}

#[tauri::command]
pub fn workspace_open_directory(path: String) -> std::result::Result<(), String> {
    let directory = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| "文件夹不可访问")?;
    if !directory.is_dir() {
        return Err("请选择可用的文件夹".into());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(display_path(&directory))
            .spawn()
            .map_err(|_| "无法打开文件夹")?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err("打开文件夹仅适用于 Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verified_copy_reopens_independently_and_rejects_tampering() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        let (profiles, data) = Profiles::open(root.join("profile"))?;
        let catalogs = Catalogs::new(data.clone())?;
        let library = catalogs.create("合成图库")?;
        let studio = Connection::open(data.join(STUDIO))?;
        studio.execute_batch(include_str!("../migrations/studio-001.sql"))?;
        studio.execute(
            "INSERT INTO albums VALUES (?1, 1, '{\"fixture\": true}')",
            [&library],
        )?;
        let photo = root.join("unrelated-photo.jpg");
        write_new(&photo, b"synthetic bytes")?;
        let backup = create_backup(&catalogs, &profiles.base, &root, |_| {})?;
        let backup = PathBuf::from(backup.path).canonicalize()?;
        assert!(create_backup(&catalogs, &profiles.base, &data, |_| {}).is_err());
        let manifest = inspect(&backup)?;
        assert_eq!(manifest.files.len(), 3);
        restore(&profiles, &backup, manifest)?;
        let (_, active) = Profiles::open(data.clone())?;
        assert!(active.starts_with(data.join(RECOVERIES)));
        assert_eq!(
            open_db(&active.join(STUDIO), false)?.query_row(
                "SELECT revision FROM albums WHERE library=?1",
                [&library],
                |row| row.get::<_, u32>(0)
            )?,
            1
        );
        let copy = Catalogs::new(active)?;
        copy.rename(&library, "恢复副本")?;
        assert_eq!(catalogs.profile()?.libraries[0].name, "合成图库");
        assert_eq!(fs::read(photo)?, b"synthetic bytes");
        profiles.select("default")?;
        assert_eq!(Profiles::open(data.clone())?.1, data);

        write_new(&backup.join("libraries.sqlite-wal"), b"unexpected journal")?;
        assert!(inspect(&backup).is_err());
        fs::remove_file(backup.join("libraries.sqlite-wal"))?;
        OpenOptions::new()
            .append(true)
            .open(backup.join(STUDIO))?
            .write_all(b"tampered")?;
        assert!(inspect(&backup).is_err());
        Ok(())
    }
}
