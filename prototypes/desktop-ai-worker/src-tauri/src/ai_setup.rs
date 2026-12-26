//! Embedded-manifest Windows CPU and CUDA component manager. No caller-supplied paths or URLs.
pub mod ai_cache;
mod hardware;
mod http;
use crate::{ai_worker::Supervisor, semantic::Jobs};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use uuid::Uuid;

const DISK: &str = "无法读写本地 AI 目录，请检查剩余空间、访问权限和文件占用。";
const INVALID: &str = "组件清单或安装记录无效，请重新获取可信安装包。";
const INTEGRITY: &str = "文件校验失败，未启用新组件。请重试下载。";
const BUSY: &str = "另一个安装任务正在运行，请稍后再试。";
const ACTIVE: &str = "请先暂停图库分析，等待当前任务结束后再试。";
const SPACE: &str = "可用磁盘空间不足，请释放空间后重试。";
const MANIFEST: &str = include_str!("ai_setup_manifest.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Manifest {
    version: String,
    installed_bytes: u64,
    pub(crate) files: Vec<Item>,
}
#[derive(Deserialize)]
pub(crate) struct Item {
    pub(crate) path: String,
    pub(crate) size: u64,
    url: String,
    pub(crate) sha256: String,
}

pub(crate) fn manifest() -> Result<Manifest, String> {
    bundle(false)
}
pub(crate) fn gpu_manifest() -> Result<Manifest, String> {
    bundle(true)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Gpu {
    version: String,
    installed_bytes: u64,
    wheel: Item,
}
#[derive(Deserialize)]
struct Options {
    gpu: Gpu,
}

fn bundle(cuda: bool) -> Result<Manifest, String> {
    let mut m: Manifest = serde_json::from_str(MANIFEST).map_err(|_| INVALID)?;
    if cuda {
        let gpu = serde_json::from_str::<Options>(MANIFEST)
            .map_err(|_| INVALID)?
            .gpu;
        *m.files
            .iter_mut()
            .find(|f| f.path.starts_with("wheels/torch-"))
            .ok_or(INVALID)? = gpu.wheel;
        m.version = gpu.version;
        m.installed_bytes = gpu.installed_bytes;
    }
    let mut paths = std::collections::HashSet::new();
    if m.files.is_empty()
        || m.files.iter().any(|f| {
            f.size == 0
                || f.sha256.len() != 64
                || !f.sha256.bytes().all(|c| c.is_ascii_hexdigit())
                || !paths.insert(f.path.to_ascii_lowercase())
                || f.path.split('/').any(|s| {
                    s.is_empty()
                        || s.ends_with('.')
                        || !s
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"._-+".contains(&c))
                })
                || !tauri::Url::parse(&f.url).is_ok_and(|u| http::trusted(&u, false))
        })
    {
        return Err(INVALID.into());
    }
    Ok(m)
}

#[derive(Default, Serialize, Deserialize)]
struct Slots {
    active: Option<String>,
    previous: Option<String>,
}

fn safe(path: &Path) -> Result<(), String> {
    for dir in path.ancestors().take_while(|p| !p.as_os_str().is_empty()) {
        match dir.symlink_metadata() {
            Ok(m) if m.file_attributes() & 0x400 != 0 => return Err(DISK.into()),
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(DISK.into()),
            _ => {}
        }
    }
    Ok(())
}
fn read_slots(root: &Path) -> Result<Slots, String> {
    let file = root.join("slots.json");
    safe(&file)?;
    if !file.exists() {
        return Ok(Slots::default());
    }
    let slots: Slots =
        serde_json::from_slice(&fs::read(file).map_err(|_| DISK)?).map_err(|_| INVALID)?;
    for id in [&slots.active, &slots.previous].into_iter().flatten() {
        if !Uuid::parse_str(id).is_ok_and(|u| u.to_string() == *id) {
            return Err(INVALID.into());
        }
    }
    Ok(slots)
}
fn write_slots(root: &Path, slots: &Slots) -> Result<(), String> {
    let tmp = root.join(format!("{}.new", Uuid::new_v4()));
    let mut f = File::create_new(&tmp).map_err(|_| DISK)?;
    f.write_all(&serde_json::to_vec(slots).map_err(|_| INVALID)?)
        .and_then(|_| f.sync_all())
        .map_err(|_| DISK)?;
    drop(f);
    fs::rename(tmp, root.join("slots.json")).map_err(|_| DISK.into())
}
fn version_dir(root: &Path, id: &Option<String>) -> Option<PathBuf> {
    let path = root.join("versions").join(id.as_ref()?);
    let python = path.join("runtime/python.exe");
    safe(&python).ok()?;
    (python.is_file() && path.join("verified").is_file()).then_some(path)
}
pub fn active_dir() -> Option<PathBuf> {
    let root = super::setup_root().ok()?;
    version_dir(&root, &read_slots(&root).ok()?.active)
}

struct Progress {
    cuda: bool,
    phase: &'static str,
    message: String,
    bytes: u64,
    running: bool,
    stop: Option<&'static str>,
}
static LIVE: Mutex<Progress> = Mutex::new(Progress {
    cuda: false,
    phase: "idle",
    message: String::new(),
    bytes: 0,
    running: false,
    stop: None,
});
fn progress() -> std::sync::MutexGuard<'static, Progress> {
    LIVE.lock().unwrap_or_else(|e| e.into_inner())
}
fn checkpoint() -> Result<(), String> {
    match progress().stop {
        Some(_) => Err("操作中止".into()),
        None => Ok(()),
    }
}
fn step(phase: &'static str, message: &str, bytes: u64) {
    let mut p = progress();
    p.phase = phase;
    p.message = message.to_owned();
    p.bytes = bytes;
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupStatus {
    gpu_total_bytes: u64,
    gpu_installed_bytes: u64,
    gpu_required_bytes: u64,
    gpu_installed: bool,
    gpu_download_bytes: u64,
    cpu_download_bytes: u64,
    installing_cuda: bool,
    phase: &'static str,
    message: String,
    downloaded_bytes: u64,
    total_bytes: u64,
    installed_bytes: u64,
    model_bytes: u64,
    free_bytes: u64,
    required_bytes: u64,
    installed: bool,
    can_rollback: bool,
    hardware: hardware::Hardware,
    recommended: &'static str,
    version: String,
}

fn remaining(root: &Path, m: &Manifest) -> u64 {
    m.files
        .iter()
        .filter(|i| {
            !root
                .join("downloads")
                .join(&i.path)
                .metadata()
                .is_ok_and(|v| v.len() == i.size)
        })
        .map(|i| i.size)
        .sum()
}
fn required(root: &Path, m: &Manifest) -> Result<u64, String> {
    ai_cache::required_bytes(root, m)
}
fn status() -> Result<SetupStatus, String> {
    let root = super::setup_root()?;
    let m = manifest()?;
    let slots = read_slots(&root)?;
    let gpu = gpu_manifest()?;
    let active = version_dir(&root, &slots.active);
    let installed = active.is_some();
    let gpu_installed = active
        .is_some_and(|p| fs::read_to_string(p.join("verified")).is_ok_and(|s| s == gpu.version));
    let total = m.files.iter().map(|i| i.size).sum();
    let hardware = hardware::inspect();
    let free = hardware::free(&root)?;
    let p = progress();
    let phase = if p.phase == "idle" && installed {
        "installed"
    } else if p.phase == "installed" && !installed {
        "idle"
    } else {
        p.phase
    };
    Ok(SetupStatus {
        gpu_total_bytes: gpu.files.iter().map(|f| f.size).sum(),
        gpu_required_bytes: required(&root, &gpu)?,
        gpu_installed_bytes: gpu.installed_bytes,
        gpu_installed,
        gpu_download_bytes: remaining(&root, &gpu),
        cpu_download_bytes: remaining(&root, &m),
        installing_cuda: p.cuda,
        phase,
        message: p.message.clone(),
        downloaded_bytes: p.bytes,
        total_bytes: total,
        installed_bytes: m.installed_bytes,
        model_bytes: version_dir(&root, &slots.active).map_or(0, |dir| {
            m.files
                .iter()
                .filter(|f| f.path.starts_with("models/"))
                .filter_map(|f| dir.join(&f.path).metadata().ok())
                .map(|i| i.len())
                .sum()
        }),
        free_bytes: free,
        required_bytes: required(&root, &m)?,
        installed,
        can_rollback: version_dir(&root, &slots.previous).is_some(),
        recommended: if hardware.recommend_cuda()
            && (gpu_installed || free >= required(&root, &gpu)?)
        {
            "cuda"
        } else {
            "cpu"
        },
        hardware,
        version: m.version,
    })
}
#[tauri::command]
pub async fn ai_setup_status() -> Result<SetupStatus, String> {
    tauri::async_runtime::spawn_blocking(status)
        .await
        .map_err(|_| DISK)?
}

fn verify(path: &Path, item: &Item) -> Result<bool, String> {
    use sha2::{Digest, Sha256};
    let Ok(meta) = path.metadata() else {
        return Ok(false);
    };
    if !meta.is_file() || meta.len() != item.size {
        return Ok(false);
    }
    let mut file = File::open(path).map_err(|_| DISK)?;
    let mut buf = vec![0u8; 256 * 1024];
    let mut hash = Sha256::new();
    loop {
        checkpoint()?;
        let n = file.read(&mut buf).map_err(|_| DISK)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(hash
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
        == item.sha256)
}

/// An optional mounted QA ISO contains flat, digest-named files only.
/// File names are hints. Both the source and copied bytes must match the embedded SHA-256.
fn optical_copy(item: &Item) -> Option<PathBuf> {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    (b'D'..=b'Z').find_map(|letter| {
        let drive = format!("{}:/", letter as char);
        let wide: Vec<_> = drive.encode_utf16().chain(Some(0)).collect();
        if unsafe { GetDriveTypeW(wide.as_ptr()) } != 5 {
            return None;
        }
        let file = PathBuf::from(drive)
            .join("FRAYO09")
            .join(&item.sha256[..60]);
        file.is_file().then_some(file)
    })
}
fn download(dir: &Path, item: &Item, done: u64) -> Result<(), String> {
    let local = optical_copy(item).or_else(|| {
        if !item.path.starts_with("models/") {
            return None;
        }
        std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("FRAYO/AI").join(&item.path))
    });
    fetch(dir, item, done, local)
}
fn fetch(dir: &Path, item: &Item, done: u64, local: Option<PathBuf>) -> Result<(), String> {
    let dest = dir.join(&item.path);
    let part = dir.join(format!("{}.part", item.path));
    let marker = dir.join(format!("{}.etag", item.path));
    safe(&marker)?;
    safe(&dest)?;
    safe(&part)?;
    fs::create_dir_all(dest.parent().ok_or(DISK)?).map_err(|_| DISK)?;
    step("verifying", "正在校验文件", done);
    if verify(&dest, item)? {
        return Ok(());
    }
    if !verify(&part, item)? {
        if part.metadata().is_ok_and(|m| m.len() >= item.size) {
            fs::remove_file(&part).map_err(|_| DISK)?
        }
        let model = item.path.starts_with("models/");
        if let Some(local) =
            local.filter(|p| safe(p).is_ok() && p.metadata().is_ok_and(|m| m.len() == item.size))
        {
            step("checking", "正在校验本机组件", done);
            if verify(&local, item)? {
                if part.exists() {
                    fs::remove_file(&part).map_err(|_| DISK)?
                }
                let mut input = File::open(local).map_err(|_| DISK)?;
                let mut output = File::create_new(&part).map_err(|_| DISK)?;
                std::io::copy(&mut input, &mut output).map_err(|_| DISK)?;
            }
        }
        if !part.metadata().is_ok_and(|m| m.len() == item.size) {
            let offset = part.metadata().map_or(0, |m| m.len());
            let msg = if item.path.starts_with("models/opus") {
                "正在下载中文搜索增强模型"
            } else if model {
                "正在下载图片理解模型"
            } else {
                "正在下载运行组件"
            };
            step("downloading", msg, done + offset);
            let response = http::Response::open(&item.url, offset, item.size)?;
            let mut written = response.offset;
            // Persist only the hash of the strong ETag, never signed URLs.
            if written > 0 && marker.is_file() {
                let mut old = Vec::new();
                File::open(&marker)
                    .and_then(|f| f.take(33).read_to_end(&mut old))
                    .map_err(|_| DISK)?;
                if response.validator.as_ref().map(|v| v.as_slice()) != Some(old.as_slice()) {
                    fs::remove_file(&part).map_err(|_| DISK)?;
                    fs::remove_file(&marker).map_err(|_| DISK)?;
                    return Err(INTEGRITY.into());
                }
            }
            if written == 0 {
                if marker.is_file() {
                    fs::remove_file(&marker).map_err(|_| DISK)?;
                }
                if let Some(tag) = response.validator {
                    File::create_new(&marker)
                        .and_then(|mut f| f.write_all(&tag))
                        .map_err(|_| DISK)?;
                }
            }
            if written == 0 && part.exists() {
                fs::remove_file(&part).map_err(|_| DISK)?
            }
            let mut file = OpenOptions::new()
                .append(true)
                .create(true)
                .open(&part)
                .map_err(|_| DISK)?;

            // Never append to a hard link into an unrelated library.
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{
                GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            };
            let mut info = BY_HANDLE_FILE_INFORMATION::default();
            if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
                || info.nNumberOfLinks != 1
                || file.metadata().map_err(|_| DISK)?.len() != written
            {
                return Err(DISK.into());
            }
            let mut buf = vec![0u8; 128 * 1024];
            loop {
                checkpoint()?;
                let n = response.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                written += n as u64;
                if written > item.size {
                    return Err(INTEGRITY.into());
                }
                file.write_all(&buf[..n]).map_err(|_| DISK)?;
                progress().bytes = done + written;
            }
            file.sync_all().map_err(|_| DISK)?;
            if written < item.size {
                return Err("下载中断，请重试以继续下载。".into());
            }
        }
        step("verifying", "正在校验文件", done + item.size);
        if !verify(&part, item)? {
            fs::remove_file(&part).map_err(|_| DISK)?;
            return Err(INTEGRITY.into());
        }
    }
    fs::rename(part, dest).map_err(|_| DISK)?;
    if marker.is_file() {
        let _ = fs::remove_file(marker);
    }
    Ok(())
}

fn exclusive(root: &Path) -> Result<File, String> {
    let path = root.join("install.lock");
    safe(&path)?;
    fs::create_dir_all(root).map_err(|_| DISK)?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|_| DISK)?;
    lock.try_lock().map_err(|_| BUSY)?;
    Ok(lock)
}
fn change(root: &Path, slots: &Slots, jobs: &Jobs, worker: &Supervisor) -> Result<(), String> {
    if jobs.busy() {
        return Err(ACTIVE.into());
    }
    worker.stop();
    write_slots(root, slots)
}
fn remove(root: &Path, m: &Manifest, worker: &Supervisor, jobs: &Jobs) -> Result<(), String> {
    // Detach before reclaiming. Only the managed UUID folders and explicitly
    // named downloads belong to this installer. Never recurse over setup_root.
    let versions = root.join("versions");
    safe(&versions)?;
    change(root, &Slots::default(), jobs, worker)?;
    if versions.is_dir() {
        for entry in fs::read_dir(&versions).map_err(|_| DISK)? {
            let path = entry.map_err(|_| DISK)?.path();
            if !path
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|s| Uuid::parse_str(s).is_ok_and(|u| u.to_string() == s))
            {
                continue;
            }
            safe(&path)?;
            if path.join(".frayo-managed").is_file() {
                fs::remove_dir_all(path).map_err(|_| DISK)?;
            }
        }
    }
    for item in &m.files {
        for suffix in ["", ".part", ".etag"] {
            let file = root
                .join("downloads")
                .join(format!("{}{suffix}", item.path));
            safe(&file)?;
            if file.is_file() {
                fs::remove_file(file).map_err(|_| DISK)?
            }
        }
    }
    Ok(())
}
fn install(
    root: &Path,
    m: &Manifest,
    slots: &Slots,
    worker: &Supervisor,
    jobs: &Jobs,
    cuda: bool,
    automatic: bool,
) -> Result<(), String> {
    if !cfg!(target_arch = "x86_64") {
        return Err("此组件仅适用于 Windows x64。".into());
    }
    let dir = root.join("downloads");
    let total: u64 = m.files.iter().map(|i| i.size).sum();
    if hardware::free(root)? < required(root, m)? {
        return Err(SPACE.into());
    }
    let mut done = 0;
    for (index, item) in m.files.iter().enumerate() {
        checkpoint()?;
        let previous = version_dir(root, &slots.active)
            .map(|p| p.join(&item.path))
            .filter(|p| item.path.starts_with("models/") && p.is_file());
        let transfer = || {
            http::retry(|| match &previous {
                Some(path) => fetch(&dir, item, done, Some(path.clone())),
                None => download(&dir, item, done),
            })
        };
        let result = transfer();
        let result = if result.as_ref().err().map(String::as_str) == Some(INTEGRITY) {
            checkpoint()?;
            transfer()
        } else {
            result
        };
        result.map_err(|reason| {
            let label = if item.path.starts_with("models/opus") {
                "中文搜索增强"
            } else if item.path.starts_with("models/") {
                "图片理解"
            } else if item.path.contains("torch-") {
                "推理引擎"
            } else {
                "运行组件"
            };
            let bytes = progress().bytes.saturating_sub(done).min(item.size);
            format!(
                "{label}（第 {}/{} 项，本项已处理 {}%）。{reason} 可重试本项或导入离线包。",
                index + 1,
                m.files.len(),
                bytes * 100 / item.size
            )
        })?;
        done += item.size;
    }
    checkpoint()?;
    let id = Uuid::new_v4().to_string();
    let staging = root.join("versions").join(&id);
    safe(&staging)?;
    fs::create_dir_all(staging.parent().ok_or(DISK)?)
        .and_then(|_| fs::create_dir(&staging))
        .map_err(|_| DISK)?;
    let result = (|| {
        fs::write(staging.join(".frayo-managed"), m.version.as_bytes()).map_err(|_| DISK)?;
        step("installing", "正在配置本地 AI 并测试图片分析", total);
        crate::ai_distribution::install_selected(&dir, &staging, cuda, automatic)?;
        fs::write(staging.join("verified"), m.version.as_bytes()).map_err(|_| DISK)?;
        let next = Slots {
            active: Some(id),
            previous: slots.active.clone(),
        };
        version_dir(root, &next.active).ok_or(INTEGRITY)?;
        let mut live = progress();
        if live.stop.is_some() {
            return Err("操作中止".into());
        }
        live.phase = "switching";
        drop(live);
        change(root, &next, jobs, worker)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result
}

fn run(
    action: &str,
    cuda: bool,
    automatic: bool,
    worker: &Supervisor,
    jobs: &Jobs,
) -> Result<(), String> {
    let root = super::setup_root()?;
    let _lock = exclusive(&root)?;
    if jobs.busy() {
        return Err(ACTIVE.into());
    }
    let mut slots = read_slots(&root)?;
    let mut m = bundle(cuda)?;
    match action {
        "remove" => {
            m.files.extend(
                gpu_manifest()?
                    .files
                    .into_iter()
                    .filter(|i| i.path.starts_with("wheels/torch-")),
            );
            remove(&root, &m, worker, jobs)
        }
        "rollback" => {
            let path = version_dir(&root, &slots.previous).ok_or("没有可恢复的版本。")?;
            for item in m.files.iter().filter(|i| i.path.starts_with("models/")) {
                let model = path.join(&item.path);
                safe(&model)?;
                if !verify(&model, item)? {
                    return Err(INTEGRITY.into());
                }
            }
            std::mem::swap(&mut slots.active, &mut slots.previous);
            change(&root, &slots, jobs, worker)
        }
        "install" => install(&root, &m, &slots, worker, jobs, cuda, automatic),
        _ => Err(INVALID.into()),
    }
}

#[tauri::command]
pub async fn ai_setup_action(
    action: String,
    backend: Option<String>,
    worker: tauri::State<'_, Arc<Supervisor>>,
    jobs: tauri::State<'_, Arc<Jobs>>,
) -> Result<SetupStatus, String> {
    let automatic = backend.as_deref() == Some("auto");
    let cuda = match backend.as_deref() {
        Some("auto") => status()?.recommended == "cuda",
        Some("cuda") => true,
        Some("cpu") | None => false,
        _ => return Err(INVALID.into()),
    };
    {
        let mut p = progress();
        match action.as_str() {
            "pause" | "cancel" => {
                if !p.running
                    || !matches!(
                        p.phase,
                        "checking" | "verifying" | "downloading" | "installing"
                    )
                {
                    return Err("此阶段无法中止，请等待操作完成。".into());
                }
                p.stop = Some(if action == "pause" {
                    "paused"
                } else {
                    "cancelled"
                });
                p.message = "等待当前操作结束…".into();
            }
            "install" | "remove" | "rollback" => {
                if p.running {
                    return Err(BUSY.into());
                }
                p.running = true;
                p.cuda = cuda;
                p.bytes = 0;
                p.stop = None;
                p.phase = if action == "install" {
                    "checking"
                } else {
                    "switching"
                };
                p.message = match action.as_str() {
                    "remove" => "正在移除本地 AI 组件",
                    "rollback" => "正在校验上一版本",
                    _ => "正在检查电脑",
                }
                .into();
                let worker = worker.inner().clone();
                let jobs = jobs.inner().clone();
                std::thread::spawn(move || {
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        run(&action, cuda, automatic, &worker, &jobs)
                    }))
                    .unwrap_or_else(|_| Err("组件准备失败，请重试。".into()));
                    let mut p = progress();
                    let (phase, message) = match (p.stop.take(), result) {
                        (Some("paused"), _) => {
                            ("paused", "已暂停，继续时将复用已下载文件。".into())
                        }
                        (Some(_), _) => ("cancelled", "已取消，已下载文件将保留供重试。".into()),
                        (_, Err(e)) => ("error", e),
                        (_, Ok(())) if action == "remove" => {
                            ("idle", "已移除独立 AI 组件。".into())
                        }
                        (_, Ok(())) => ("installed", "组件已安装，请启动本地 AI。".into()),
                    };
                    p.phase = phase;
                    p.message = message;
                    p.running = false;
                });
            }
            _ => return Err(INVALID.into()),
        }
    }
    ai_setup_status().await
}

#[cfg(test)]
mod tests;
