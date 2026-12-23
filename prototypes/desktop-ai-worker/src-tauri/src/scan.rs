use crate::{
    analysis_store,
    catalog::{Catalogs, Result},
    metadata,
};
use image::ImageFormat;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::{
    collections::HashMap,
    fs::{self, File, Metadata, OpenOptions},
    io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant, UNIX_EPOCH},
};

const SCAN_BATCH_SIZE: usize = 24;
const SCAN_BATCH_INTERVAL: Duration = Duration::from_millis(150);

#[cfg(all(windows, debug_assertions))]
struct QaManifest {
    root: PathBuf,
    entries: HashMap<PathBuf, std::collections::BTreeSet<PathBuf>>,
}

#[cfg(all(windows, debug_assertions))]
static QA_MANIFEST: std::sync::OnceLock<QaManifest> = std::sync::OnceLock::new();

#[cfg(all(windows, debug_assertions))]
pub fn load_qa_manifest(path: &Path) -> Result<()> {
    let (root, files): (PathBuf, Vec<PathBuf>) = serde_json::from_slice(&fs::read(path)?)?;
    let (root, _) = root_identity(&root)?;
    let mut entries: HashMap<PathBuf, std::collections::BTreeSet<PathBuf>> = HashMap::new();
    if files.is_empty() {
        return Err("QA manifest is empty".into());
    }
    for relative in files {
        if relative.as_os_str().is_empty()
            || !relative.components().all(|part| matches!(part, std::path::Component::Normal(_)))
        {
            return Err("QA manifest requires paths relative to the source".into());
        }
        let mut child = root.join(relative);
        while child != root {
            let parent = child.parent().ok_or("QA manifest path escaped source")?.to_owned();
            if !entries.entry(parent.clone()).or_default().insert(child) {
                break;
            }
            child = parent;
        }
    }
    QA_MANIFEST.set(QaManifest { root, entries }).map_err(|_| "QA manifest already loaded".into())
}

fn scan_entries(directory: &Path) -> Result<Box<dyn Iterator<Item = io::Result<PathBuf>> + '_>> {
    #[cfg(all(windows, debug_assertions))]
    if let Some(manifest) = QA_MANIFEST.get() {
        if !directory.starts_with(&manifest.root) {
            return Err("Scanned source does not match the QA manifest".into());
        }
        return Ok(Box::new(manifest.entries.get(directory).into_iter().flatten().cloned().map(Ok)));
    }
    Ok(Box::new(fs::read_dir(directory)?.map(|entry| entry.map(|entry| entry.path()))))
}

struct Observation {
    size: Option<i64>,
    fingerprint: Option<String>,
    format: Option<String>,
    state: String,
    analysis_id: Option<i64>,
}

struct Discovered {
    path: String,
    observation: Observation,
    analysis: Option<(String, Option<metadata::Analysis>)>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Complete,
    Paused,
    Offline,
    Error,
}

struct Scan<'a> {
    db: &'a mut Connection,
    root_id: i64,
    attempt: i64,
    recursive: bool,
    scan_tag: String,
    force: bool,
}

impl Scan<'_> {
    fn state(&self, status: &str, message: Option<&str>) -> Result<()> {
        self.db.execute(
            "UPDATE roots SET status=?1,message=?2 WHERE id=?3 AND attempt=?4 AND bound=1",
            params![status, message, self.root_id, self.attempt],
        )?;
        Ok(())
    }

    fn current(&self) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM roots WHERE id=?1 AND attempt=?2 AND bound=1)",
            params![self.root_id, self.attempt],
            |row| row.get(0),
        )?)
    }

    fn cached(
        &self,
        path: &str,
        fingerprint: &str,
        analysis_id: i64,
    ) -> Result<Option<Observation>> {
        for table in ["pending", "photos"] {
            let sql = format!("SELECT size,fingerprint,format,state,analysis_id FROM {table}
                                WHERE root_id=?1 AND path=?2 AND fingerprint=?3 AND state IN ('valid','invalid') AND analysis_id=?4");
            let result = self
                .db
                .query_row(
                    &sql,
                    params![self.root_id, path, fingerprint, analysis_id],
                    |r| {
                        Ok(Observation {
                            size: r.get(0)?,
                            fingerprint: r.get(1)?,
                            format: r.get(2)?,
                            state: r.get(3)?,
                            analysis_id: r.get(4)?,
                        })
                    },
                )
                .optional()?;
            if result.is_some() {
                return Ok(result);
            }
        }
        Ok(None)
    }

    fn stage(&self, path: &str, photo: Observation) -> Result<()> {
        self.db.execute(
            "INSERT INTO pending(root_id,path,size,fingerprint,format,state,analysis_id,attempt,modified,filename)
             SELECT id,?1,?2,?3,?4,?5,?6,attempt,?9,?10 FROM roots WHERE id=?7 AND attempt=?8 AND bound=1
             ON CONFLICT(root_id,path) DO UPDATE SET size=excluded.size,fingerprint=excluded.fingerprint,
             format=excluded.format,state=excluded.state,analysis_id=excluded.analysis_id,attempt=excluded.attempt,modified=excluded.modified,filename=excluded.filename",
            params![path, photo.size, photo.fingerprint, photo.format, photo.state, photo.analysis_id, self.root_id, self.attempt, modified_seconds(photo.fingerprint.as_deref()),basename(path)],
        )?;
        Ok(())
    }

    fn stage_batch(&self, batch: &mut Vec<Discovered>) -> Result<()> {
        let tx = rusqlite::Transaction::new_unchecked(self.db, TransactionBehavior::Immediate)?;
        if self.current()? {
            let mut ids = HashMap::new();
            for mut photo in batch.drain(..) {
                if let Some((key, analysis)) = photo.analysis {
                    let id = match ids.get(&key) {
                        Some(&id) => id,
                        None => {
                            let id = analysis_store::save(self.db, &key, &self.scan_tag, analysis)?;
                            ids.insert(key, id);
                            id
                        }
                    };
                    photo.observation.analysis_id = Some(id);
                }
                self.stage(&photo.path, photo.observation)?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    fn publish(&mut self, skipped: i64) -> Result<Outcome> {
        let transaction = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let updated = transaction.execute(
            "UPDATE roots SET status='complete',message=NULL,force_generation=NULL,skipped=?1 WHERE id=?2 AND attempt=?3 AND bound=1",
            params![skipped, self.root_id, self.attempt],
        )?;
        if updated != 1 {
            return Ok(Outcome::Paused);
        }
        transaction.execute(
            "UPDATE photos AS p SET state='missing' WHERE root_id=?1
             AND (?3 OR (instr(p.path,'/')=0 AND instr(p.path,char(92))=0)) AND NOT EXISTS
             (SELECT 1 FROM pending s WHERE s.root_id=p.root_id AND s.path=p.path AND s.attempt=?2)",
            params![self.root_id, self.attempt, self.recursive],
        )?;
        transaction.execute(
            "INSERT INTO photos(root_id,path,size,fingerprint,format,state,analysis_id,modified,filename,imported)
             SELECT root_id,path,size,fingerprint,format,state,analysis_id,modified,filename,unixepoch() FROM pending WHERE root_id=?1 AND attempt=?2
             ON CONFLICT(root_id,path) DO UPDATE SET size=coalesce(excluded.size,photos.size),
             fingerprint=coalesce(excluded.fingerprint,photos.fingerprint),
             modified=coalesce(excluded.modified,photos.modified),filename=excluded.filename,
             format=coalesce(excluded.format,photos.format),state=excluded.state,
             analysis_id=coalesce(excluded.analysis_id,photos.analysis_id)",
            params![self.root_id, self.attempt],
        )?;
        transaction.execute("DELETE FROM pending WHERE root_id=?1", [self.root_id])?;
        transaction.execute(
            "DELETE FROM analysis WHERE NOT EXISTS(SELECT 1 FROM photos WHERE analysis_id=analysis.id)
             AND NOT EXISTS(SELECT 1 FROM pending WHERE analysis_id=analysis.id)
             AND NOT EXISTS(SELECT 1 FROM roots WHERE status='scanning')", [],
        )?;
        transaction.commit()?;
        Ok(Outcome::Complete)
    }
}

pub fn scan(
    catalogs: &Catalogs,
    library: &str,
    root_id: i64,
    cancel: &AtomicBool,
) -> Result<Outcome> {
    scan_inner(catalogs, library, root_id, cancel, false, || {})
}

pub fn recheck(
    catalogs: &Catalogs,
    library: &str,
    root_id: i64,
    cancel: &AtomicBool,
) -> Result<Outcome> {
    scan_inner(catalogs, library, root_id, cancel, true, || {})
}

fn scan_inner(
    catalogs: &Catalogs,
    library: &str,
    root_id: i64,
    cancel: &AtomicBool,
    force: bool,
    checkpoint: impl FnMut(),
) -> Result<Outcome> {
    scoped(catalogs, library, root_id, cancel, force, true, checkpoint)
}

pub fn scoped(
    catalogs: &Catalogs,
    library: &str,
    root_id: i64,
    cancel: &AtomicBool,
    force: bool,
    recursive: bool,
    mut checkpoint: impl FnMut(),
) -> Result<Outcome> {
    let mut db = catalogs.library(library)?;
    let (path, identity, attempt, generation): (String, String, i64, Option<i64>) = db.query_row(
        "UPDATE roots SET force_generation=CASE WHEN ?2 THEN attempt+1 ELSE force_generation END,attempt=attempt+1,status='scanning',message=NULL
         WHERE id=?1 AND bound=1 RETURNING path,identity,attempt,force_generation",
        params![root_id, force],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    let mut job = Scan {
        db: &mut db,
        root_id,
        attempt,
        recursive,
        scan_tag: format!("{root_id}:{}", generation.unwrap_or(attempt)),
        force: generation.is_some(),
    };
    let root = PathBuf::from(path);
    let outcome = run(&mut job, &root, &identity, cancel, &mut checkpoint);
    if outcome.is_err() {
        job.state("error", Some("扫描未完成，已保留上次有效结果"))?;
    }
    outcome
}

fn run(
    job: &mut Scan<'_>,
    root: &Path,
    identity: &str,
    cancel: &AtomicBool,
    checkpoint: &mut impl FnMut(),
) -> Result<Outcome> {
    let verify_root = || -> io::Result<bool> {
        Ok(root_identity(root)? == (root.to_owned(), identity.to_owned()))
    };
    if !verify_root().unwrap_or(false) {
        job.state("offline", Some("来源目录暂不可访问或身份已变化"))?;
        return Ok(Outcome::Offline);
    }
    #[cfg(all(windows, debug_assertions))]
    if QA_MANIFEST.get().is_some_and(|manifest| manifest.root != root) {
        return Err("Scanned source does not match the QA manifest".into());
    }

    let mut dirs = vec![root.to_path_buf()];
    let mut skipped = 0;
    let mut first = true;
    while let Some(directory) = dirs.pop() {
        if stopped(job, cancel)? {
            return Ok(Outcome::Paused);
        }
        let result = walk_directory(
            job,
            root,
            &directory,
            &mut dirs,
            &mut skipped,
            cancel,
            &mut first,
            checkpoint,
        );
        match result {
            Ok(true) => {}
            Ok(false) => return Ok(Outcome::Paused),
            Err(_) => {
                let online = verify_root().unwrap_or(false);
                let (status, message, outcome) = if online {
                    (
                        "error",
                        "部分目录无法完成扫描，保留上次结果",
                        Outcome::Error,
                    )
                } else {
                    (
                        "offline",
                        "扫描期间来源断开，保留上次结果",
                        Outcome::Offline,
                    )
                };
                job.state(status, Some(message))?;
                return Ok(outcome);
            }
        }
    }
    if stopped(job, cancel)? {
        return Ok(Outcome::Paused);
    }
    if !verify_root().unwrap_or(false) {
        job.state("offline", Some("扫描期间来源断开，保留上次结果"))?;
        return Ok(Outcome::Offline);
    }
    job.publish(skipped)
}

fn stopped(job: &Scan<'_>, cancel: &AtomicBool) -> Result<bool> {
    if !job.current()? {
        return Ok(true);
    }
    if cancel.load(Ordering::Relaxed) {
        job.state("paused", Some("扫描已暂停，可继续"))?;
        return Ok(true);
    }
    Ok(false)
}

fn walk_directory(
    job: &Scan<'_>,
    root: &Path,
    directory: &Path,
    dirs: &mut Vec<PathBuf>,
    skipped: &mut i64,
    cancel: &AtomicBool,
    first: &mut bool,
    checkpoint: &mut impl FnMut(),
) -> Result<bool> {
    let (resolved, _) = root_identity(directory)?;
    if resolved != directory || !resolved.starts_with(root) {
        return Err("目录在扫描期间已改变".into());
    }
    let mut batch = Vec::with_capacity(SCAN_BATCH_SIZE);
    let mut last_commit = Instant::now();
    for entry in scan_entries(directory)? {
        if stopped(job, cancel)? {
            if !batch.is_empty() {
                job.stage_batch(&mut batch)?;
            }
            return Ok(false);
        }
        let path = entry?;
        let info = fs::symlink_metadata(&path)?;
        if reparse(&info) {
            *skipped += 1;
        } else if info.is_dir() {
            if job.recursive {
                dirs.push(path);
            }
        } else if info.is_file() {
            let Some(format) = extension_format(&path) else {
                if unsupported_photo_extension(&path) {
                    *skipped += 1;
                }
                continue;
            };
            let relative = path
                .strip_prefix(root)?
                .to_str()
                .ok_or("文件名不能表示为 Unicode")?;
            let discovered = inspect(job, root, &path, relative, format, cancel)?;
            if stopped(job, cancel)? {
                if !batch.is_empty() {
                    job.stage_batch(&mut batch)?;
                }
                return Ok(false);
            }
            batch.push(discovered);
            if *first
                || batch.len() >= SCAN_BATCH_SIZE
                || last_commit.elapsed() >= SCAN_BATCH_INTERVAL
            {
                job.stage_batch(&mut batch)?;
                *first = false;
                last_commit = Instant::now();
                checkpoint();
            }
        }
    }
    if !batch.is_empty() {
        job.stage_batch(&mut batch)?;
        checkpoint();
    }
    Ok(true)
}

pub fn confirm_roots(
    paths: &[PathBuf],
    recursive: bool,
    mut confirm: impl FnMut(&Path, usize) -> bool,
) -> Result<Vec<(PathBuf, String, usize)>> {
    let preview = || paths.iter().map(|path| preview_root(path, recursive)).collect::<Result<Vec<_>>>();
    let plan = preview()?;
    if !plan.iter().all(|(path, _, count)| confirm(path, *count)) {
        return Ok(vec![]);
    }
    if preview()? != plan { return Err("目录已变化，请重新选择".into()); }
    Ok(plan)
}

/// Count names only. Follow the same recursion and reparse rules as the scanner.
pub fn preview_root(path: &Path, recursive: bool) -> Result<(PathBuf, String, usize)> {
    let (root, identity) = root_identity(path)?;
    let mut stack = vec![root.clone()];
    let mut count = 0;
    while let Some(dir) = stack.pop() {
        if root_identity(&dir)?.0 != dir || !dir.starts_with(&root) {
            return Err("目录已改变，请重新选择".into());
        }
        for entry in fs::read_dir(dir)? {
            let p = entry?.path();
            let info = fs::symlink_metadata(&p)?;
            if reparse(&info) { continue; }
            if recursive && info.is_dir() { stack.push(p); }
            else if info.is_file() && extension_format(&p).is_some() { count += 1; }
        }
    }
    Ok((root, identity, count))
}

fn extension_format(path: &Path) -> Option<ImageFormat> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" | "mpo" => Some(ImageFormat::Jpeg),
        "png" => Some(ImageFormat::Png),
        "webp" => Some(ImageFormat::WebP),
        _ => None,
    }
}

fn unsupported_photo_extension(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|ext| ext.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "tif" | "tiff" | "heic" | "heif" | "avif" | "jxl" | "gif" | "bmp"
            | "dng" | "cr2" | "cr3" | "nef" | "arw" | "raf" | "orf" | "rw2" | "pef" | "srw"
    )
}

fn inspect(
    job: &Scan<'_>,
    root: &Path,
    path: &Path,
    relative: &str,
    format: ImageFormat,
    cancel: &AtomicBool,
) -> Result<Discovered> {
    let observed = |observation, analysis| Discovered {
        path: relative.to_owned(),
        observation,
        analysis,
    };
    let prepare = || -> io::Result<_> {
        let file = open_verified(root, path)?;
        let initial = file.metadata()?;
        let fingerprint = fingerprint(&file, &initial)?;
        Ok((file, initial, fingerprint))
    };
    let Ok((mut file, initial, fingerprint)) = prepare() else {
        return Ok(observed(unavailable(), None));
    };
    // Include the verified input format and processing version so upgrades reanalyze P2.1 rows.
    let key = format!("p2.2-1:{format:?}:{fingerprint}");
    let (analysis_id, valid, pending_analysis) =
        match analysis_store::find(job.db, &key, job.force.then_some(job.scan_tag.as_str()))? {
            Some((id, valid)) => {
                if let Some(prior) = job.cached(relative, &fingerprint, id)? {
                    return Ok(observed(prior, None));
                }
                (Some(id), valid, None)
            }
            None => {
                let Ok(analysis) = metadata::inspect(&mut file, format, cancel) else {
                    return Ok(observed(unavailable(), None));
                };
                let Ok(after) = file.metadata() else {
                    return Ok(observed(unavailable(), None));
                };
                if !self::fingerprint(&file, &after).is_ok_and(|after| after == fingerprint)
                    || !file_path(&file, path).is_ok_and(|after| after == path)
                {
                    return Ok(observed(unavailable(), None));
                }
                let valid = analysis.is_some();
                (None, valid, Some((key, analysis)))
            }
        };
    Ok(observed(
        Observation {
            size: Some(i64::try_from(initial.len())?),
            fingerprint: Some(fingerprint),
            format: valid.then(|| format.extensions_str()[0].to_owned()),
            state: if valid { "valid" } else { "invalid" }.into(),
            analysis_id,
        },
        pending_analysis,
    ))
}

pub fn open_verified(root: &Path, path: &Path) -> io::Result<File> {
    let file = readonly(path, false)?;
    let initial = file.metadata()?;
    if reparse(&initial)
        || !initial.is_file()
        || file_path(&file, path)? != path
        || !path.starts_with(root)
    {
        return Err(io::Error::other("来源文件路径变更"));
    }
    Ok(file)
}

pub fn basename(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

pub fn modified_seconds(fingerprint: Option<&str>) -> Option<i64> {
    let (_, nanos) = fingerprint?.rsplit_once(':')?;
    i64::try_from(nanos.parse::<i128>().ok()?.div_euclid(1_000_000_000)).ok()
}

pub fn fingerprint(file: &File, info: &Metadata) -> io::Result<String> {
    let modified = info.modified()?;
    let time = match modified.duration_since(UNIX_EPOCH) {
        Ok(value) => value.as_nanos().to_string(),
        Err(value) => format!("-{}", value.duration().as_nanos()),
    };
    Ok(format!("{}:{}:{}", identity(file, info)?, info.len(), time))
}

fn unavailable() -> Observation {
    Observation {
        size: None,
        fingerprint: None,
        format: None,
        state: "unavailable".into(),
        analysis_id: None,
    }
}

pub fn root_identity(path: &Path) -> io::Result<(PathBuf, String)> {
    let file = readonly(path, true)?;
    let info = file.metadata()?;
    if !info.is_dir() || reparse(&info) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "来源须为普通目录",
        ));
    }
    Ok((file_path(&file, path)?, identity(&file, &info)?))
}

#[cfg(windows)]
fn readonly(path: &Path, directory: bool) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
    };
    let mut opts = OpenOptions::new();
    opts.read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
    if !directory {
        opts.share_mode(FILE_SHARE_READ);
    }
    opts.open(path)
}

#[cfg(not(windows))]
fn readonly(path: &Path, _directory: bool) -> io::Result<File> {
    OpenOptions::new().read(true).open(path)
}

fn reparse(info: &Metadata) -> bool {
    if info.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        return info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    }
    #[cfg(not(windows))]
    false
}

#[cfg(windows)]
fn file_path(file: &File, _path: &Path) -> io::Result<PathBuf> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
    let handle = file.as_raw_handle();
    let mut wide = vec![0u16; 512];
    loop {
        let len =
            unsafe { GetFinalPathNameByHandleW(handle, wide.as_mut_ptr(), wide.len() as u32, 0) }
                as usize;
        if len == 0 {
            return Err(io::Error::last_os_error());
        }
        if len < wide.len() {
            return Ok(PathBuf::from(std::ffi::OsString::from_wide(&wide[..len])));
        }
        wide.resize(len + 1, 0);
    }
}

#[cfg(not(windows))]
fn file_path(_file: &File, path: &Path) -> io::Result<PathBuf> {
    fs::canonicalize(path)
}

#[cfg(windows)]
fn identity(file: &File, _info: &Metadata) -> io::Result<String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    Ok(format!(
        "{}:{}:{}",
        info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
    ))
}

#[cfg(unix)]
fn identity(_file: &File, info: &Metadata) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    Ok(format!("{}:{}", info.dev(), info.ino()))
}

#[cfg(test)]
#[path = "scan_tests.rs"]
mod tests;

#[test]
fn preview_counts_only_eligible_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::create_dir(root.join("sub")).unwrap();
    for p in ["a.PNG", "b.txt", "sub/c.jpg"] { fs::write(root.join(p), []).unwrap(); }
    assert_eq!(preview_root(root, false).unwrap().2, 1);
    assert_eq!(preview_root(root, true).unwrap().2, 2);
    assert!(preview_root(&root.join("missing"), true).is_err());
}

#[test]
fn cancelled_or_changed_selection_never_returns_roots() {
    let dir = tempfile::tempdir().unwrap();
    let paths = [dir.path().to_owned()];
    assert!(confirm_roots(&[], true, |_, _| panic!()).unwrap().is_empty());
    assert!(confirm_roots(&paths, true, |_, _| false).unwrap().is_empty());
    assert!(confirm_roots(&paths, true, |path, _| {
        fs::write(path.join("added.jpg"), []).unwrap();
        true
    }).is_err());
    assert_eq!(confirm_roots(&paths, true, |_, n| n == 1).unwrap().len(), 1);
}
