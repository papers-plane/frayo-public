use crate::ai_worker::{Backend, Supervisor};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

pub(crate) fn setup_root() -> Result<PathBuf, String> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .map(|p| p.join("com.frayo.ai097.qa/components"))
        .ok_or_else(|| "无法定位本机应用目录".into())
}

fn unpack(downloads: &Path, staging: &Path, cuda: bool) -> std::io::Result<()> {
    let bundle = if cuda {
        crate::ai_setup::gpu_manifest()
    } else {
        crate::ai_setup::manifest()
    }
    .map_err(std::io::Error::other)?;
    let runtime = staging.join("runtime");
    fs::create_dir(&runtime)?;
    for item in bundle.files {
        use std::io::Seek;
        let mut file = fs::File::open(downloads.join(&item.path))?;
        let mut digest = Sha256::new();
        use std::io::Read;
        let mut buf = vec![0u8; 131072];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            digest.update(&buf[..n]);
        }
        if file.metadata()?.len() != item.size
            || digest
                .finalize()
                .iter()
                .map(|v| format!("{v:02x}"))
                .collect::<String>()
                != item.sha256
        {
            return Err(std::io::Error::other("组件校验失败"));
        }
        file.rewind()?;
        if item.path == "vc.appx" {
            // App-local dependencies only. Never register the package or change system DLLs.
            let mut archive = zip::ZipArchive::new(file)?;
            for name in [
                "msvcp140.dll",
                "msvcp140_1.dll",
                "msvcp140_2.dll",
                "msvcp140_atomic_wait.dll",
                "msvcp140_codecvt_ids.dll",
                "vcomp140.dll",
            ] {
                std::io::copy(
                    &mut archive.by_name(name)?,
                    &mut fs::File::create_new(runtime.join(name))?,
                )?;
            }
        } else if item.path.starts_with("models/") {
            let dest = staging.join(item.path);
            fs::create_dir_all(dest.parent().unwrap())?;
            std::io::copy(&mut file, &mut fs::File::create_new(dest)?)?;
        } else {
            // Only the pinned embedded distribution and purelib/platlib wheels.
            // No installer entry points, pip, PATH or global interpreter.
            zip::ZipArchive::new(file)?.extract(&runtime)?;
        }
    }
    Ok(())
}

pub(crate) fn setup_install(downloads: &Path, staging: &Path) -> Result<(), String> {
    install_selected(downloads, staging, false, false)
}
pub(crate) fn install_selected(
    downloads: &Path,
    staging: &Path,
    cuda: bool,
    automatic: bool,
) -> Result<(), String> {
    unpack(downloads, staging, cuda)
        .map_err(|_| "无法解包本地组件，请检查磁盘空间并修复".to_string())?;
    let worker = Supervisor::default();
    let script = if cfg!(test) {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("worker/worker.py")
    } else {
        std::env::current_exe()
            .map_err(|_| "无法定位程序")?
            .with_file_name("worker")
            .join("worker.py")
    };
    worker
        .start_selected(
            staging.join("runtime/python.exe"),
            script,
            if cuda { Backend::Cuda } else { Backend::Cpu },
            automatic,
        )
        .map_err(|_| "无法启动本地图片分析")?;
    let start = Instant::now();
    let result = loop {
        match worker.health().status {
            "ready" => {
                break crate::ai_worker::verify_worker(&worker)
                    .and_then(|device| {
                        if (cuda && device == "cuda:0")
                            || (device == "cpu"
                                && (!cuda
                                    || (automatic && worker.health().fallback_reason.is_some())))
                        {
                            Ok(())
                        } else {
                            Err("unexpected_device")
                        }
                    })
                    .map_err(|_| "图片或文字分析未通过，请检查组件")
            }
            "failed" => break Err("运行组件未能启动，请检查系统兼容性"),
            _ if start.elapsed() > Duration::from_secs(90) => break Err("测试运行超时"),
            _ => std::thread::sleep(Duration::from_millis(100)),
        }
    };
    worker.stop();
    result.map_err(String::from)
}

#[test]
#[ignore = "requires verified offline QA cache"]
fn install_cpu_from_cache() {
    let tmp = tempfile::tempdir().unwrap();
    fs::write(tmp.path().join(".frayo-managed"), "cpu-2").unwrap();
    setup_install(
        Path::new(&std::env::var_os("FRAYO_QA_CACHE").unwrap()),
        tmp.path(),
    )
    .unwrap();
}

#[test]
#[ignore = "real RTX and official CUDA cache required"]
fn gpu_install_and_probe() {
    use base64::Engine;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    fs::write(root.join(".frayo-managed"), "cu128-1").unwrap();
    let start = Instant::now();
    install_selected(
        &PathBuf::from(std::env::var_os("FRAYO_GPU_CACHE").unwrap()),
        root,
        true,
        false,
    )
    .unwrap();
    println!("verified install {:?}", start.elapsed());
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("worker/worker.py");
    for mode in [Backend::Cuda, Backend::Cpu] {
        let w = Supervisor::default();
        let start = Instant::now();
        w.start(root.join("runtime/python.exe"), script.clone(), mode)
            .unwrap();
        while w.health().status == "starting" && start.elapsed() < Duration::from_secs(90) {
            std::thread::sleep(Duration::from_millis(20));
        }
        println!("startup {:?} {:?}", mode, start.elapsed());
        assert_eq!(w.health().status, "ready");
        let start = Instant::now();
        let mut first = 0;
        for i in 0..50 {
            let data: Vec<u8> = (0..224 * 224 * 3)
                .map(|n| ((n * 37 + i * 19 + n / 759) % 256) as u8)
                .collect();
            let rgb = base64::engine::general_purpose::STANDARD.encode(data);
            let response = w
                .semantic(serde_json::json!({"action":"images","images":[rgb],"profile":true}))
                .unwrap();
            if i == 0 {
                first = start.elapsed().as_millis();
            }
            assert_eq!(
                response["device"],
                if mode == Backend::Cuda {
                    "cuda:0"
                } else {
                    "cpu"
                }
            );
            if i == 49 {
                println!(
                    "first_ms={} fifty_ms={} precision={} memory={} timing={}",
                    first,
                    start.elapsed().as_millis(),
                    response["precision"],
                    response["memory"],
                    response["timings"]
                );
            }
        }
        for text in ["模型摄影", "a photograph"] {
            let result = w
                .semantic(serde_json::json!({"action":"text","text":text,"translate":true}))
                .unwrap();
            println!(
                "text {} device={} mode={} peak={}",
                text,
                result["device"],
                result["query_mode"],
                result["memory"]["peak_allocated_bytes"]
            );
            if text == "模型摄影" {
                assert_ne!(result["query_mode"], "fallback");
            }
        }
        w.stop();
    }
}
