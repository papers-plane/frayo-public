use super::{Catalogs, Result, CACHE, MAX_BYTES, SIZES};
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap},
    fs, io,
    path::{Path, PathBuf},
    time::SystemTime,
};
use uuid::Uuid;

const MIB: u64 = 1024 * 1024;
const DEFAULT_MIB: u64 = 4096;
const MIN_MIB: u64 = 32;
const MAX_MIB: u64 = 65_536;
const BUDGET_FILE: &str = "preview-cache-budget-mib";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    bytes: u64,
    budget_mib: u64,
}

pub(crate) struct Cache {
    _profile_lock: fs::File,
    budget_mib: u64,
    bytes: u64,
    entries: HashMap<PathBuf, (SystemTime, u64)>,
    order: BTreeSet<(SystemTime, PathBuf)>,
}

impl Cache {
    fn open(catalogs: &Catalogs) -> Result<Self> {
        let profile = catalogs.data_path();
        let lock = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(profile.join("preview-cache.lock"))?;
        lock.try_lock()
            .map_err(|_| "预览缓存正在由另一个窗口管理")?;
        let config = profile.join(BUDGET_FILE);
        let budget_mib = match fs::symlink_metadata(&config) {
            Ok(metadata)
                if metadata.is_file()
                    && metadata.len() <= 8
                    && fs::canonicalize(&config)? == config =>
            {
                fs::read_to_string(&config)?
                    .trim()
                    .parse::<u64>()
                    .ok()
                    .filter(|mib| (MIN_MIB..=MAX_MIB).contains(mib))
                    .unwrap_or(DEFAULT_MIB)
            }
            Ok(_) => DEFAULT_MIB,
            Err(err) if err.kind() == io::ErrorKind::NotFound => DEFAULT_MIB,
            Err(err) => return Err(err.into()),
        };
        let mut cache = Self {
            _profile_lock: lock,
            budget_mib,
            bytes: 0,
            entries: HashMap::new(),
            order: BTreeSet::new(),
        };
        for library in catalogs.profile()?.libraries {
            if Uuid::parse_str(&library.id).is_err() {
                continue;
            }
            let directory = profile.join(library.id).join(CACHE);
            if fs::canonicalize(&directory).ok().as_ref() != Some(&directory) {
                continue;
            }
            for shard in fs::read_dir(&directory)? {
                let shard = shard?;
                let name = shard.file_name();
                let Some(name) = name
                    .to_str()
                    .filter(|name| name.len() == 2 && lower_hex(name))
                else {
                    continue;
                };
                let path = shard.path();
                if !shard.file_type()?.is_dir() || fs::canonicalize(&path)? != path {
                    continue;
                }
                for item in fs::read_dir(path)? {
                    let item = item?;
                    if !item.file_type()?.is_file()
                        || !item
                            .file_name()
                            .to_str()
                            .is_some_and(|file| derivative_name(file, name))
                    {
                        continue;
                    }
                    let meta = item.metadata()?;
                    cache.record(
                        item.path(),
                        meta.len(),
                        meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                    );
                }
            }
        }
        Ok(cache)
    }

    fn remove_record(&mut self, path: &Path) {
        if let Some((time, bytes)) = self.entries.remove(path) {
            self.bytes -= bytes;
            self.order.remove(&(time, path.to_path_buf()));
        }
    }

    fn record(&mut self, path: PathBuf, bytes: u64, time: SystemTime) {
        self.remove_record(&path);
        self.bytes += bytes;
        self.order.insert((time, path.clone()));
        self.entries.insert(path, (time, bytes));
    }

    fn prune(&mut self, reserve: u64, keep: &[PathBuf]) {
        if self.bytes + reserve <= self.budget_mib * MIB {
            return;
        }
        let mut skipped = Vec::new();
        while self.bytes + reserve > self.budget_mib * MIB {
            let Some((time, path)) = self.order.pop_first() else {
                break;
            };
            if keep.contains(&path) {
                skipped.push((time, path));
                continue;
            }
            // Recheck the directory immediately before removal. A replaced
            // shard or cache directory must never redirect an eviction.
            let parent = path.parent().expect("cached derivative has a parent");
            if fs::canonicalize(parent).ok().as_deref() != Some(parent) {
                skipped.push((time, path));
                continue;
            }
            match fs::symlink_metadata(&path) {
                Ok(meta) if !meta.file_type().is_file() => {
                    skipped.push((time, path));
                    continue;
                }
                _ => {}
            }
            match fs::remove_file(&path) {
                Ok(()) => self.remove_record(&path),
                Err(err) if err.kind() == io::ErrorKind::NotFound => self.remove_record(&path),
                Err(_) => skipped.push((time, path)),
            }
        }
        self.order.extend(skipped);
    }

    fn usage(&self) -> Usage {
        Usage {
            bytes: self.bytes,
            budget_mib: self.budget_mib,
        }
    }
}

fn lower_hex(s: &str) -> bool {
    s.bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn derivative_name(file: &str, shard: &str) -> bool {
    let Some((digest, suffix)) = file.split_once('-') else {
        return false;
    };
    digest.len() == 64
        && digest.starts_with(shard)
        && lower_hex(digest)
        && matches!(suffix, "256.bin" | "640.bin" | "1280.bin")
}

fn with_cache<T>(catalogs: &Catalogs, f: impl FnOnce(&mut Cache) -> Result<T>) -> Result<T> {
    let mut state = catalogs
        .preview_cache
        .lock()
        .map_err(|_| "缩略图缓存状态异常")?;
    if state.is_none() {
        let mut cache = Cache::open(catalogs)?;
        cache.prune(0, &[]);
        *state = Some(cache);
    }
    f(state.as_mut().expect("opened cache"))
}

pub fn usage(catalogs: &Catalogs) -> Result<Usage> {
    with_cache(catalogs, |cache| Ok(cache.usage()))
}

pub fn set_budget(catalogs: &Catalogs, mib: u64) -> Result<Usage> {
    if !(MIN_MIB..=MAX_MIB).contains(&mib) {
        return Err("缩略图缓存预算必须在 32–65536 MiB 之间".into());
    }
    with_cache(catalogs, |cache| {
        let directory = catalogs.data_path();
        let temporary = directory.join(format!(".preview-budget-{}.tmp", Uuid::new_v4()));
        let result = (|| -> io::Result<()> {
            use io::Write;
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)?;
            writeln!(file, "{mib}")?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temporary, directory.join(BUDGET_FILE))
        })();
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result?;
        cache.budget_mib = mib;
        cache.prune(0, &[]);
        Ok(cache.usage())
    })
}

pub fn touch(catalogs: &Catalogs, path: &Path) {
    let _ = with_cache(catalogs, |cache| {
        if let Some((_, bytes)) = cache.entries.get(path).copied() {
            cache.record(path.to_path_buf(), bytes, SystemTime::now());
        }
        Ok(())
    });
}

pub fn write(
    catalogs: &Catalogs,
    paths: &[PathBuf; SIZES.len()],
    index: usize,
    bytes: &[u8],
) -> Result<()> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_BYTES {
        return Err("缩略图超出缓存大小限制".into());
    }
    let length = bytes.len() as u64 + 32;
    with_cache(catalogs, |cache| {
        // Reserve the complete temporary file before rename. Keep the sibling
        // sizes of the current photo together during this write.
        cache.prune(length, paths);
        if cache.bytes + length > cache.budget_mib * MIB {
            return Err("缩略图缓存空间不足，请在设置中调整预算".into());
        }
        super::write_cached(&paths[index], bytes)?;
        cache.record(paths[index].clone(), length, SystemTime::now());
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accounting_and_eviction_are_profile_wide_and_preserve_unrelated_files() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let catalogs = Catalogs::new(temp.path().join("profile"))?;
        let a = catalogs.create("a")?;
        let b = catalogs.create("b")?;
        let seed = |library: &str, key: &str| -> Result<PathBuf> {
            let dir = catalogs
                .data_path()
                .join(library)
                .join(CACHE)
                .join(&key[..2]);
            fs::create_dir_all(&dir)?;
            Ok(dir.join(format!("{key}-256.bin")))
        };
        let oldest = seed(&a, &"a".repeat(64))?;
        let recent = seed(&b, &"b".repeat(64))?;
        let untouched = oldest.with_file_name("keep.bin");
        let db = catalogs.data_path().join(&a).join("catalog.sqlite");
        let before = fs::read(&db)?;
        for path in [&oldest, &recent, &untouched] {
            fs::File::create(path)?.set_len(24 * MIB)?;
        }
        assert_eq!(usage(&catalogs)?.bytes, 48 * MIB);
        touch(&catalogs, &recent);
        assert_eq!(set_budget(&catalogs, 32)?.bytes, 24 * MIB);
        assert!(!oldest.exists());
        assert!(recent.exists() && untouched.exists());
        assert_eq!(fs::read(db)?, before);
        let data = catalogs.data_path().to_path_buf();
        drop(catalogs);
        let restarted = Catalogs::new(data)?;
        assert_eq!(usage(&restarted)?.budget_mib, 32);
        assert_eq!(usage(&restarted)?.bytes, 24 * MIB);
        Ok(())
    }
}
