//! Cache operations are limited to embedded manifest paths. Never accept a path from the WebView.
use super::*;
use tauri_plugin_dialog::DialogExt;

const RESERVE: u64 = 256 * 1024 * 1024;
const PACKAGE: &str = "离线包缺失、损坏或版本不匹配。请选择完整的本版组件文件夹。";

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    runtime_bytes: u64,
    model_bytes: u64,
    previous_bytes: u64,
    cache_bytes: u64,
    partial_bytes: u64,
    free_bytes: u64,
    message: String,
}

fn file_size(path: &Path) -> Result<u64, String> {
    safe(path)?;
    match path.metadata() {
        Ok(m) if m.is_file() => Ok(m.len()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        _ => Err(DISK.into()),
    }
}

// The UI polls this estimate. Trust length for budgeting only. fetch() still hashes every item.
pub(super) fn required_bytes(root: &Path, m: &Manifest) -> Result<u64, String> {
    let downloads = root.join("downloads");
    let mut bytes = m.installed_bytes + RESERVE;
    for item in &m.files {
        if file_size(&downloads.join(&item.path))? != item.size {
            let partial = file_size(&downloads.join(format!("{}.part", item.path)))?;
            bytes += if partial <= item.size {
                item.size - partial
            } else {
                item.size
            };
        }
    }
    Ok(bytes)
}

fn tree_size(path: &Path) -> Result<u64, String> {
    safe(path)?;
    if !path.try_exists().map_err(|_| DISK)? {
        return Ok(0);
    }
    let mut pending = vec![path.to_owned()];
    let mut bytes = 0;
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(dir).map_err(|_| DISK)? {
            let entry = entry.map_err(|_| DISK)?;
            let meta = entry.metadata().map_err(|_| DISK)?;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(DISK.into());
            }
            if meta.is_dir() {
                pending.push(entry.path());
            } else if meta.is_file() {
                bytes += meta.len();
            }
        }
    }
    Ok(bytes)
}

fn inspect(root: &Path, manifests: &[Manifest], clear: bool) -> Result<Report, String> {
    let slots = read_slots(root)?;
    let mut report = Report::default();
    if let Some(path) = version_dir(root, &slots.active) {
        report.runtime_bytes = tree_size(&path.join("runtime"))?;
        report.model_bytes = tree_size(&path.join("models"))?;
    }
    if let Some(path) = version_dir(root, &slots.previous) {
        report.previous_bytes = tree_size(&path)?;
    }
    let downloads = root.join("downloads");
    let mut seen = std::collections::HashSet::new();
    for item in manifests.iter().flat_map(|m| &m.files) {
        if !seen.insert(&item.path) {
            continue;
        }
        for suffix in ["", ".part", ".etag"] {
            let path = downloads.join(format!("{}{suffix}", item.path));
            let size = file_size(&path)?;
            if clear && path.is_file() {
                fs::remove_file(path).map_err(|_| DISK)?;
            } else if suffix.is_empty() {
                report.cache_bytes += size;
            } else {
                report.partial_bytes += size;
            }
        }
    }
    report.free_bytes = hardware::free(root)?;
    Ok(report)
}

fn package_path(dir: &Path, item: &Item) -> PathBuf {
    let regular = dir.join(&item.path);
    if regular.is_file() {
        regular
    } else {
        dir.join(&item.sha256[..60])
    }
}

fn single_file(path: &Path) -> Result<File, String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    safe(path)?;
    let file = File::open(path).map_err(|_| PACKAGE)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.nNumberOfLinks != 1
    {
        return Err(PACKAGE.into());
    }
    Ok(file)
}

// A user-selected parent receives a new folder. Existing files are never overwritten.
fn export(root: &Path, parent: &Path, m: &Manifest) -> Result<(), String> {
    safe(parent)?;
    let downloads = root.join("downloads");
    for item in &m.files {
        let src = downloads.join(&item.path);
        single_file(&src).map_err(|_| "下载缓存不完整。请先修复对应组件。")?;
        if !verify(&src, item)? {
            return Err(PACKAGE.into());
        }
    }
    if hardware::free(parent)? < m.files.iter().map(|i| i.size).sum::<u64>() + RESERVE {
        return Err(SPACE.into());
    }
    let folder = parent.join(format!("FRAYO-{}-{}", m.version, Uuid::new_v4()));
    fs::create_dir(&folder).map_err(|_| DISK)?;
    for item in &m.files {
        let mut input = single_file(&downloads.join(&item.path))?.take(item.size);
        let dest = folder.join(&item.sha256[..60]);
        safe(&dest)?;
        let mut output = File::create_new(&dest).map_err(|_| DISK)?;
        std::io::copy(&mut input, &mut output).map_err(|_| DISK)?;
        output.sync_all().map_err(|_| DISK)?;
        drop(output);
        if !verify(&dest, item)? {
            return Err(PACKAGE.into());
        }
    }
    Ok(())
}

// Verify the complete set before updating downloads. No archive extraction, external
// manifest, execution or network fallback occurs here. The installer revalidates on use.
fn import(root: &Path, dir: &Path, m: &Manifest, free: u64) -> Result<(), String> {
    safe(dir)?;
    let downloads = root.join("downloads");
    let mut pending = Vec::new();
    let mut required = RESERVE;
    for item in &m.files {
        let src = package_path(dir, item);
        single_file(&src)?;
        if !verify(&src, item)? {
            return Err(PACKAGE.into());
        }
        let dest = downloads.join(&item.path);
        safe(&dest)?;
        if dest.exists() {
            single_file(&dest)?;
        }
        if !verify(&dest, item)? {
            required += item.size;
            pending.push((src, dest, item));
        }
    }
    if free < required {
        return Err(SPACE.into());
    }
    for (src, dest, item) in pending {
        let parent = dest.parent().ok_or(DISK)?;
        fs::create_dir_all(parent).map_err(|_| DISK)?;
        safe(&src)?;
        let mut input = single_file(&src)?.take(item.size);
        let tmp = parent.join(format!("{}.new", Uuid::new_v4()));
        let mut output = File::create_new(&tmp).map_err(|_| DISK)?;
        let result = (|| {
            std::io::copy(&mut input, &mut output).map_err(|_| DISK)?;
            output.sync_all().map_err(|_| DISK)?;
            drop(output);
            if !verify(&tmp, item)? {
                return Err(PACKAGE.into());
            }
            fs::rename(&tmp, dest).map_err(|_| DISK.to_owned())
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result?;
    }
    Ok(())
}

#[tauri::command]
pub async fn ai_cache_manage(app: tauri::AppHandle, action: String) -> Result<Report, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = crate::setup_root()?;
        let cpu = manifest()?;
        let gpu = gpu_manifest()?;
        if !matches!(
            action.as_str(),
            "inspect" | "clear" | "import" | "exportCpu" | "exportGpu"
        ) {
            return Err(INVALID.into());
        }
        let exporting = matches!(action.as_str(), "exportCpu" | "exportGpu");
        let source = if action == "import" || exporting {
            app.dialog()
                .file()
                .set_title(if exporting {
                    "选择存放离线组件副本的位置"
                } else {
                    "选择本版离线组件目录或 FRAYO09 文件夹"
                })
                .blocking_pick_folder()
                .map(|p| p.into_path().map_err(|_| PACKAGE))
                .transpose()?
        } else {
            None
        };
        let _lock = exclusive(&root)?;
        let mut message = "";
        if let Some(dir) = source {
            if exporting {
                export(&root, &dir, if action == "exportGpu" { &gpu } else { &cpu })?;
                message = "已在所选位置新建并复核离线组件文件夹。请勿公开分发。";
            } else {
                let use_gpu = gpu.files.iter().any(|i| {
                    !cpu.files.iter().any(|c| c.path == i.path) && package_path(&dir, i).is_file()
                });
                let selected = if use_gpu { &gpu } else { &cpu };
                import(&root, &dir, selected, hardware::free(&root)?)?;
                message = if use_gpu {
                    "已校验并导入 NVIDIA 组件。请选择对应模式安装或修复。"
                } else {
                    "已校验并导入 CPU 组件。请选择 CPU 模式安装或修复。"
                };
            }
        } else if action == "clear" {
            message = "已清理本版本下载缓存。已安装组件和图库保持不变。";
        }
        let mut report = inspect(&root, &[cpu, gpu], action == "clear")?;
        report.message = message.to_owned();
        Ok(report)
    })
    .await
    .map_err(|_| DISK)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn fixture() -> Manifest {
        Manifest {
            version: "test".into(),
            installed_bytes: 10,
            files: vec![Item {
                path: "wheels/example.whl".into(),
                url: String::new(),
                size: 3,
                sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),
            }],
        }
    }

    #[test]
    fn offline_roundtrip_does_not_overwrite_or_accept_hard_links() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let m = fixture();
        let file = root.join("downloads/wheels/example.whl");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, b"abc").unwrap();
        let output = root.join("output");
        fs::create_dir(&output).unwrap();
        export(root, &output, &m).unwrap();
        let folder = fs::read_dir(&output)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let copy = folder.join(&m.files[0].sha256[..60]);
        let other = root.join("second");
        import(&other, &folder, &m, RESERVE + 3).unwrap();
        assert_eq!(
            fs::read(other.join("downloads/wheels/example.whl")).unwrap(),
            b"abc"
        );
        fs::hard_link(&copy, root.join("alias")).unwrap();
        assert!(import(&other, &folder, &m, RESERVE + 3).is_err());
        export(root, &output, &m).unwrap();
        assert_eq!(fs::read_dir(&output).unwrap().count(), 2);
        assert_eq!(fs::read(copy).unwrap(), b"abc");
    }

    #[test]
    fn corrupt_offline_and_low_disk_leave_live_data_untouched() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let source = root.join("source");
        fs::create_dir(&source).unwrap();
        let m = fixture();
        let flat = source.join(&m.files[0].sha256[..60]);
        fs::write(&flat, b"abd").unwrap();
        assert_eq!(import(root, &source, &m, u64::MAX).unwrap_err(), PACKAGE);
        fs::write(&flat, b"abc").unwrap();
        assert_eq!(import(root, &source, &m, RESERVE + 2).unwrap_err(), SPACE);
        assert!(!root.join("downloads").exists());
        import(root, &source, &m, RESERVE + 3).unwrap();
        assert_eq!(required_bytes(root, &m).unwrap(), RESERVE + 10);
        import(root, &source, &m, RESERVE).unwrap();
        assert_eq!(fs::read(flat).unwrap(), b"abc");
    }

    #[test]
    fn cleanup_only_recognized_files_and_resume_budget() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let downloads = root.join("downloads/wheels");
        fs::create_dir_all(&downloads).unwrap();
        fs::write(downloads.join("example.whl.part"), b"ab").unwrap();
        fs::write(downloads.join("foreign"), b"keep").unwrap();
        let id = Uuid::new_v4().to_string();
        let slot = root.join("versions").join(&id);
        fs::create_dir_all(slot.join("runtime")).unwrap();
        fs::write(slot.join("runtime/python.exe"), b"keep").unwrap();
        fs::write(slot.join("verified"), b"ok").unwrap();
        write_slots(
            root,
            &Slots {
                active: Some(id),
                previous: None,
            },
        )
        .unwrap();
        let ms = [fixture(), fixture()];
        assert_eq!(required_bytes(root, &ms[0]).unwrap(), RESERVE + 11);
        assert_eq!(inspect(root, &ms, false).unwrap().partial_bytes, 2);
        fs::write(downloads.join("example.whl"), b"abc").unwrap();
        assert_eq!(inspect(root, &ms, false).unwrap().cache_bytes, 3);
        let after = inspect(root, &ms, true).unwrap();
        assert_eq!(after.runtime_bytes, 4);
        assert_eq!(after.cache_bytes + after.partial_bytes, 0);
        assert_eq!(required_bytes(root, &ms[0]).unwrap(), RESERVE + 13);
        assert_eq!(fs::read(downloads.join("foreign")).unwrap(), b"keep");
        assert_eq!(
            version_dir(root, &read_slots(root).unwrap().active),
            Some(slot)
        );
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires a verified QA cache and free space for a disposable CPU installation"]
fn offline_recovery_and_cleanup_real_cache() {
    let source = PathBuf::from(std::env::var_os("FRAYO_QA_CACHE").unwrap());
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let m = manifest().unwrap();
    let total = m.files.iter().map(|i| i.size).sum::<u64>();
    assert!(hardware::free(root).unwrap() >= required_bytes(root, &m).unwrap());
    let start = std::time::Instant::now();
    import(root, &source, &m, hardware::free(root).unwrap()).unwrap();
    println!("verified import {:?}", start.elapsed());
    let before = inspect(root, std::slice::from_ref(&m), false).unwrap();
    assert_eq!(before.cache_bytes, total);
    assert_eq!(
        required_bytes(root, &m).unwrap(),
        m.installed_bytes + RESERVE
    );
    let id = Uuid::new_v4().to_string();
    let slot = root.join("versions").join(&id);
    fs::create_dir_all(&slot).unwrap();
    fs::write(slot.join(".frayo-managed"), &m.version).unwrap();
    let start = std::time::Instant::now();
    crate::ai_distribution::setup_install(&root.join("downloads"), &slot).unwrap();
    println!("verified unpack and check {:?}", start.elapsed());
    fs::write(slot.join("verified"), &m.version).unwrap();
    write_slots(
        root,
        &Slots {
            active: Some(id),
            previous: None,
        },
    )
    .unwrap();
    let before = inspect(root, std::slice::from_ref(&m), false).unwrap();
    println!(
        "cache {} runtime {} models {} free {}",
        before.cache_bytes, before.runtime_bytes, before.model_bytes, before.free_bytes
    );
    let after = inspect(root, &[m], true).unwrap();
    println!(
        "after clear {} runtime {} models {} free {}",
        after.cache_bytes, after.runtime_bytes, after.model_bytes, after.free_bytes
    );
    assert_eq!(after.runtime_bytes, before.runtime_bytes);
    assert_eq!(after.model_bytes, before.model_bytes);
    assert_eq!(after.cache_bytes + after.partial_bytes, 0);
    assert!(after.runtime_bytes > 0 && after.model_bytes > 0);
}

#[test]
#[ignore = "local QA only, requires a complete matching cache and 10 GB temporary space"]
fn alpha3_real_export_import() {
    let source = PathBuf::from(std::env::var_os("FRAYO_QA_CACHE").unwrap());
    let m = if std::env::var_os("FRAYO_QA_GPU").is_some() {
        gpu_manifest().unwrap()
    } else {
        manifest().unwrap()
    };
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    import(root, &source, &m, hardware::free(root).unwrap()).unwrap();
    let media = tempfile::tempdir().unwrap();
    export(root, media.path(), &m).unwrap();
    let package = fs::read_dir(media.path()).unwrap().next().unwrap().unwrap().path();
    let dest = tempfile::tempdir().unwrap();
    import(dest.path(), &package, &m, hardware::free(dest.path()).unwrap()).unwrap();
    for f in &m.files {
        assert!(verify(&dest.path().join("downloads").join(&f.path), f).unwrap());
    }
    println!("{} verified {} files {} bytes", m.version, m.files.len(), m.files.iter().map(|f| f.size).sum::<u64>());
}
