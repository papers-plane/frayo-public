use super::{is_virtual_environment, Backend, Health, Supervisor, Task};
use serde::Serialize;
use std::{
    fs::File,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{path::BaseDirectory, AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;

fn ai_data_directory() -> Option<PathBuf> {
    #[cfg(all(windows,not(test)))]
    if std::env::var_os("FRAYO_WORKER_PYTHON").is_none() {
        return crate::ai_setup::active_dir();
    }
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).map(|path| path.join("FRAYO/AI"))
}

fn development_root() -> Option<PathBuf> {
    #[cfg(test)]
    {
        return Path::new(env!("CARGO_MANIFEST_DIR")).parent().map(Path::to_path_buf);
    }
    #[cfg(all(debug_assertions, not(test)))]
    {
        let working_directory = std::env::current_dir().ok()?;
        working_directory
            .ancestors()
            .find(|dir| dir.join("worker/worker.py").is_file())
            .map(Path::to_path_buf)
    }
    #[cfg(not(any(test, debug_assertions)))]
    {
        None
    }
}

pub(super) fn runtime_paths() -> (PathBuf, PathBuf) {
    let root = development_root();
    let python = std::env::var_os("FRAYO_WORKER_PYTHON")
        .map(PathBuf::from)
        .or_else(|| ai_data_directory()
            .map(|p| if p.join("runtime/python.exe").is_file() {p.join("runtime/python.exe")} else {p.join("runtime/Scripts/python.exe")}).filter(|p| p.is_file()))
        .or_else(|| {
            let repository = root.as_deref()?.parent()?.parent()?;
            Some(repository.join(".venv").join(if cfg!(windows) {
                "Scripts/python.exe"
            } else {
                "bin/python"
            }))
        })
        .unwrap_or_default();
    (python, root.map(|dir| dir.join("worker/worker.py")).unwrap_or_default())
}

#[tauri::command]
pub fn ai_worker_start(
    app: AppHandle,
    state: State<'_, Arc<Supervisor>>,
    backend: Backend,
    automatic:Option<bool>,
) -> Result<(), &'static str> {
    start_worker(&app, &state, backend,automatic.unwrap_or(false))
}

pub fn restore(app: &AppHandle, worker: &Supervisor) {
    let preference = worker.state.lock().unwrap().preferred_backend();
    if let Some(backend) = preference {
        let automatic=worker.state.lock().unwrap().resume_file.as_ref()
            .and_then(|f|std::fs::read_to_string(f).ok()).is_some_and(|s|s.trim()=="auto");
        let _ = start_worker(app, worker, backend,automatic);
    }
}

fn start_worker(app: &AppHandle, state: &Supervisor, backend: Backend,automatic:bool) -> Result<(), &'static str> {
    let (python, script) = worker_paths(app);
    let started=std::time::Instant::now();
    let result=state.start_selected(python,script,backend,automatic);
    if result.is_ok(){crate::telemetry::event("AI Worker","start","ok",None,None,started.elapsed().as_millis() as u64);}
    result
}

fn worker_paths(app: &AppHandle) -> (PathBuf, PathBuf) {
    let (python, source_script) = runtime_paths();
    let resource = app.path().resolve("worker/worker.py", BaseDirectory::Resource).ok();
    let script = resource.filter(|path| path.is_file()).unwrap_or_else(|| {
        if cfg!(debug_assertions) { source_script } else { PathBuf::new() }
    });
    (python, script)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Configuration {
    runtime_found: bool,
    worker_found: bool,
    runtime: Option<String>,
    model_directory: Option<String>,
    model_free_bytes: Option<u64>,
}

#[cfg(windows)]
fn available_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let directory = path.ancestors().find(|candidate| candidate.is_absolute() && candidate.is_dir())?;
    let directory: Vec<_> = directory.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut free = 0;
    let success = unsafe {
        GetDiskFreeSpaceExW(directory.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut())
    };
    (success != 0).then_some(free)
}

#[cfg(not(windows))]
fn available_bytes(_path: &Path) -> Option<u64> {
    None
}

#[tauri::command]
pub fn ai_worker_configuration(app: AppHandle) -> Configuration {
    let (python, script) = worker_paths(&app);
    let data = ai_data_directory();
    let runtime = if python.as_os_str().is_empty() {
        data.as_ref().map(|path| path.join("runtime/Scripts/python.exe"))
    } else {
        Some(python.clone())
    };
    let model = std::env::var_os("FRAYO_MODEL_DIR").filter(|path| !path.is_empty())
        .map(PathBuf::from).or_else(|| data.map(|path| path.join("models/siglip-base-patch16-224")));
    Configuration {
        runtime_found: is_virtual_environment(&python),
        worker_found: script.is_absolute() && script.is_file(),
        runtime: runtime.map(|path| path.to_string_lossy().into_owned()),
        model_free_bytes: model.as_deref().and_then(available_bytes),
        model_directory: model.map(|path| path.to_string_lossy().into_owned()),
    }
}

#[tauri::command]
pub async fn ai_worker_verify(state: State<'_, Arc<Supervisor>>) -> Result<String, &'static str> {
    let worker = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || verify_worker(&worker))
        .await.map_err(|_| "worker_verification_failed")?
}

pub(crate) fn verify_worker(worker: &Supervisor) -> Result<String, &'static str> {
    use base64::Engine;
    let rgb = base64::engine::general_purpose::STANDARD.encode(vec![128u8;224*224*3]);
    let image = worker.semantic(serde_json::json!({"action":"images","images":[rgb]}))?;
    crate::semantic::vectors(&image, 1).map_err(|_| "invalid_embedding")?;
    let response = worker.semantic(serde_json::json!({"action":"text", "text":"a photograph"}))?;
    if image["device"]!=response["device"] && response["device"]=="cpu" && worker.health().fallback_reason.is_some(){
        // The text probe was retried on CPU. Check the image probe on CPU too.
        let cpu_image=worker.semantic(serde_json::json!({"action":"images","images":[rgb]}))?;
        crate::semantic::vectors(&cpu_image,1).map_err(|_|"invalid_embedding")?;
        if cpu_image["device"]!="cpu"{return Err("invalid_embedding");}
    }else if image["device"] != response["device"] || response["loaded"] != true {
        return Err("invalid_embedding");
    }
    crate::semantic::vectors(&response, 1).map_err(|_| "invalid_embedding")?;
    response["device"].as_str().filter(|device| *device == "cpu" || device.starts_with("cuda:"))
        .map(str::to_owned).ok_or("worker_not_ready")
}

#[tauri::command]
pub fn ai_worker_health(state: State<'_, Arc<Supervisor>>) -> Health {
    state.health()
}

#[tauri::command]
pub async fn ai_worker_stop(state: State<'_, Arc<Supervisor>>) -> Result<(), &'static str> {
    let worker = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        worker.shutdown(true);
    }).await.map_err(|_| "stop_failed")
}

#[tauri::command]
pub fn ai_worker_task(state: State<'_, Arc<Supervisor>>, task_id: String) -> Result<Task, &'static str> {
    state.get(&task_id)
}

#[tauri::command]
pub fn ai_worker_cancel(state: State<'_, Arc<Supervisor>>, task_id: String) -> Result<Task, &'static str> {
    state.cancel(&task_id)
}

#[tauri::command]
pub async fn ai_worker_pick_image(
    app: AppHandle,
    state: State<'_, Arc<Supervisor>>,
) -> Result<Option<Task>, &'static str> {
    let worker = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        if worker.health().status != "ready" {
            return Err("worker_not_ready");
        }
        let selected = app.dialog().file().set_title("选择用于本地 AI 原型测试的照片")
            .add_filter("JPEG / PNG / WebP", &["jpg", "jpeg", "png", "webp"])
            .blocking_pick_file();
        let Some(selected) = selected else { return Ok(None) };
        let path = selected.into_path().map_err(|_| "invalid_image_selection")?;
        worker.submit(read_image(&path)?).map(Some)
    }).await.map_err(|_| "image_task_failed")?
}

pub(super) fn read_image(path: &Path) -> Result<Vec<u8>, &'static str> {
    // This path comes only from the native picker. Never send paths to the child.
    let file = File::open(path).map_err(|_| "image_open_failed")?;
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).map_err(|_| "image_read_failed")?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("image_too_large");
    }
    let mut reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()
        .map_err(|_| "image_decode_failed")?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().map_err(|_| "image_decode_failed")?;
    Ok(image.resize_exact(128, 128, image::imageops::FilterType::Triangle).into_rgb8().into_raw())
}
