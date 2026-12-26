use crate::{
    catalog::{Catalogs, Profile, Result, RootSummary},
    thumbnails::{self, Progress},
};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

struct Active {
    library: String,
    root: i64,
    cancelled: AtomicBool,
    thumbnail: AtomicBool,
}

type ThumbnailJobs = Arc<Mutex<HashMap<(String, i64), Progress>>>;

pub struct Desktop {
    catalogs: Catalogs,
    active: Arc<Mutex<Option<Arc<Active>>>>,
    thumbnail_jobs: ThumbnailJobs,
}

impl Desktop {
    pub fn new(catalogs: Catalogs) -> Self {
        Self {
            catalogs,
            active: Arc::new(Mutex::new(None)),
            thumbnail_jobs: Arc::default(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sources {
    roots: Vec<RootSummary>,
    running_root: Option<i64>,
    busy: bool,
    thumbnail_root: Option<i64>,
    thumbnails: HashMap<i64, Progress>,
    photo_revision: String,
}

fn lock<T>(active: &Mutex<T>) -> MutexGuard<'_, T> {
    active.lock().unwrap_or_else(|err| err.into_inner())
}

fn response<T>(result: Result<T>) -> std::result::Result<T, String> {
    result.map_err(|err| err.to_string())
}

#[tauri::command]
pub fn profile(state: State<'_, Desktop>) -> std::result::Result<Profile, String> {
    response(state.catalogs.profile())
}

#[tauri::command]
pub fn create_library(
    state: State<'_, Desktop>,
    name: String,
) -> std::result::Result<String, String> {
    response(state.catalogs.create(&name))
}

#[tauri::command]
pub fn rename_library(
    state: State<'_, Desktop>,
    library: String,
    name: String,
) -> std::result::Result<(), String> {
    response(state.catalogs.rename(&library, &name))
}

#[tauri::command]
pub fn select_library(
    state: State<'_, Desktop>,
    library: String,
) -> std::result::Result<(), String> {
    response(state.catalogs.select(&library))
}

#[tauri::command]
pub async fn bind_folders(
    recursive: Option<bool>,
    app: AppHandle,
    state: State<'_, Desktop>,
    library: String,
) -> std::result::Result<Vec<i64>, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(selection) = app
            .dialog()
            .file()
            .set_title("绑定照片文件夹")
            .blocking_pick_folders()
        else {
            return Ok(vec![]);
        };
        let paths = selection
            .into_iter()
            .map(|path| path.into_path())
            .collect::<std::result::Result<Vec<PathBuf>, _>>()
            .map_err(|err| err.to_string())?;
        if paths.is_empty() { return Ok(vec![]); }
        let deep = recursive.unwrap_or(true);
        let plan = response(crate::scan::confirm_roots(&paths, deep, |path, count| {
            let mode = if deep { "包含子目录" } else { "仅此目录" };
            let prompt = format!("{}\n{}\n待扫描 {} 个 JPG、MPO、PNG 或 WebP 文件。确认绑定此来源？",
                path.display(), mode, count);
            app.dialog().message(prompt).title("确认照片来源")
                .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel).blocking_show()
        }))?;
        if plan.is_empty() { return Ok(vec![]); }
        let selected: Vec<_> = plan.iter().map(|p| p.0.clone()).collect();
        response(catalogs.bind_confirmed(&library, plan))?;
        Ok(response(catalogs.roots(&library))?
            .into_iter()
            .filter(|root| selected.contains(&PathBuf::from(&root.path)))
            .map(|root| root.id)
            .collect())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn unbind_folder(
    state: State<'_, Desktop>,
    library: String,
    root: i64,
) -> std::result::Result<(), String> {
    if lock(&state.active)
        .as_ref()
        .is_some_and(|task| task.library == library && task.root == root)
    {
        return Err("请先暂停该来源的后台任务".into());
    }
    response(state.catalogs.unbind(&library, root))
}

#[tauri::command]
pub fn library_sources(
    state: State<'_, Desktop>,
    library: String,
    scope: Option<Vec<i64>>,
) -> std::result::Result<Sources, String> {
    let roots = response(state.catalogs.roots_in_scope(&library, scope.as_deref()))?;
    let photo_revision = response((|| {
        crate::photo_page::revision(&state.catalogs.library(&library)?, &library)
    })())?;
    let active = lock(&state.active);
    Ok(Sources {
        roots,
        photo_revision,
        busy: active.is_some(),
        running_root: active
            .as_ref()
            .filter(|task| task.library == library && !task.thumbnail.load(Ordering::Relaxed))
            .map(|task| task.root),
        thumbnail_root: active
            .as_ref()
            .filter(|task| task.library == library && task.thumbnail.load(Ordering::Relaxed))
            .map(|task| task.root),
        thumbnails: lock(&state.thumbnail_jobs)
            .iter()
            .filter(|((id, _), _)| id == &library)
            .map(|((_, root), status)| (*root, status.clone()))
            .collect(),
    })
}

#[tauri::command]
pub async fn studio_incoming(
    state: State<'_, Desktop>,
    library: String,
    root: i64,
) -> std::result::Result<Vec<crate::photo_page::Photo>, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        response((|| {
            crate::photo_page::incoming(&catalogs.library(&library)?, root)
        })())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn library_photo_page(
    state: State<'_, Desktop>,
    library: String,
    cursor: Option<crate::photo_page::Cursor>,
) -> std::result::Result<crate::photo_page::Page, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        response((|| {
            crate::photo_page::page(&mut catalogs.library(&library)?, &library, cursor)
        })())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn start_scan(
    state: State<'_, Desktop>,
    library: String,
    root: i64,
    force: Option<bool>,
    recursive: Option<bool>,
) -> std::result::Result<(), String> {
    crate::telemetry::event("Workflow","scan","ok",None,None,0);
    schedule(
        &state,
        library,
        root,
        false,
        force.unwrap_or(false),
        recursive.unwrap_or(true),
    )
}

#[tauri::command]
pub fn start_thumbnails(
    state: State<'_, Desktop>,
    library: String,
    root: i64,
) -> std::result::Result<(), String> {
    schedule(&state, library, root, true, false, true)
}

fn schedule(
    state: &Desktop,
    library: String,
    root: i64,
    thumbnail_only: bool,
    force: bool,
    recursive: bool,
) -> std::result::Result<(), String> {
    let roots = response(state.catalogs.roots(&library))?;
    if !roots.iter().any(|source| source.id == root) {
        return Err("来源不存在".into());
    }
    let mut active = lock(&state.active);
    if active.is_some() {
        return Err("已有后台任务正在运行".into());
    }
    let task = Arc::new(Active {
        library,
        root,
        cancelled: AtomicBool::new(false),
        thumbnail: AtomicBool::new(thumbnail_only),
    });
    *active = Some(task.clone());
    drop(active);
    let catalogs = state.catalogs.clone();
    let tasks = state.active.clone();
    let jobs = state.thumbnail_jobs.clone();
    tauri::async_runtime::spawn(async move {
        let worker = task.clone();
        let reports = jobs.clone();
        let result = tauri::async_runtime::spawn_blocking(move || -> Result<()> {
            if !thumbnail_only {
                if crate::scan::scoped(
                    &catalogs,
                    &worker.library,
                    worker.root,
                    &worker.cancelled,
                    force,
                    recursive,
                    || {},
                )? != crate::scan::Outcome::Complete
                {
                    return Ok(());
                }
            }
            if worker.cancelled.load(Ordering::Relaxed) {
                return Ok(());
            }
            worker.thumbnail.store(true, Ordering::Relaxed);
            let key = (worker.library.clone(), worker.root);
            let update = |progress: &Progress| {
                lock(&reports).insert(key.clone(), progress.clone());
            };
            update(&Progress {
                status: "running",
                ..Progress::default()
            });
            if thumbnails::run(
                &catalogs,
                &worker.library,
                worker.root,
                &worker.cancelled,
                update,
            )
            .is_err()
            {
                lock(&reports).entry(key).or_default().status = "error";
            }
            Ok(())
        })
        .await;
        if let Ok(Err(err)) = &result {
            eprintln!("扫描失败: {err}");
        }
        if result.is_err() && task.thumbnail.load(Ordering::Relaxed) {
            lock(&jobs)
                .entry((task.library.clone(), task.root))
                .or_default()
                .status = "error";
        }
        *lock(&tasks) = None;
    });
    Ok(())
}

#[tauri::command]
pub async fn preview_cache_usage(
    state: State<'_, Desktop>,
) -> std::result::Result<thumbnails::cache::Usage, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || response(thumbnails::cache::usage(&catalogs)))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn preview_cache_budget(
    state: State<'_, Desktop>,
    mib: u64,
) -> std::result::Result<thumbnails::cache::Usage, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || response(thumbnails::cache::set_budget(&catalogs, mib)))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn thumbnail_preview(
    state: State<'_, Desktop>,
    library: String,
    root: i64,
    relative: Option<String>,
    size: u32,
    expected_sha256: Option<String>,
) -> std::result::Result<tauri::ipc::Response, String> {
    let catalogs = state.catalogs.clone();
    let task = lock(&state.active).clone().filter(|t| t.library == library && t.root == root);
    tauri::async_runtime::spawn_blocking(move || {
        response(thumbnails::read_preview(
            &catalogs,
            &library,
            root,
            relative.as_deref(),
            size,
            expected_sha256.as_deref(),
            task.as_ref().map(|t| &t.cancelled),
        ))
        .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn photo_detail(
    state: State<'_, Desktop>,
    library: String,
    root: i64,
    relative: String,
    revision: String,
) -> std::result::Result<crate::queries::PhotoDetail, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        response((|| {
            let mut db = catalogs.library(&library)?;
            let snapshot = db.transaction()?;
            if crate::photo_page::revision(&snapshot, &library)? != revision {
                return Err("图库已更新，请重新选择照片".into());
            }
            crate::queries::detail(&snapshot, root, &relative)
        })())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn pause_scan(
    state: State<'_, Desktop>,
    library: String,
    root: i64,
) -> std::result::Result<(), String> {
    if let Some(task) = lock(&state.active)
        .as_ref()
        .filter(|task| task.library == library && task.root == root)
    {
        task.cancelled.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub async fn duplicate_groups(
    state: State<'_, Desktop>,
    library: String,
    mode: crate::queries::GroupMode,
    offset: u32,
) -> std::result::Result<crate::queries::Page, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        response((|| {
            crate::queries::groups(&mut catalogs.library(&library)?, mode, offset)
        })())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn photo_metadata(
    state: State<'_, Desktop>,
    library: String,
    term: String,
) -> std::result::Result<Vec<crate::queries::PhotoMetadata>, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        response((|| {
            crate::queries::metadata(&catalogs.library(&library)?, &term)
        })())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn workflow_page(
    state: State<'_, Desktop>,
    library: String,
    revision: String,
    filter: crate::workflow::Filter,
    after: Option<(i64, String)>,
) -> std::result::Result<Vec<crate::workflow::Item>, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        response((|| {
            let db = catalogs.library(&library)?;
            let tx = db.unchecked_transaction()?;
            crate::workflow::check_revision(&tx, &library, &revision)?;
            crate::workflow::page(&tx, &filter, after)
        })())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn workflow_edit(
    state: State<'_, Desktop>,
    library: String,
    revision: String,
    filter: crate::workflow::Filter,
    edit: crate::workflow::Edit,
) -> std::result::Result<usize, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        response((|| {
            crate::workflow::edit(
                &mut catalogs.library(&library)?,
                &filter,
                &edit,
                Some((&library, &revision)),
            )
        })())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn publication_history(
    state: State<'_, Desktop>,
    library: String,
    after: i64,
) -> std::result::Result<Vec<crate::workflow::Publication>, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        response((|| {
            crate::workflow::history(&catalogs.library(&library)?, after)
        })())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn explore(
    state: State<'_, Desktop>,
    library: String,
    revision: String,
    request: crate::discovery::Request,
) -> std::result::Result<serde_json::Value, String> {
    let catalogs = state.catalogs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        response((|| {
            crate::discovery::query(
                &mut catalogs.library(&library)?,
                &library,
                &revision,
                request,
            )
        })())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SemanticRequest {
    Classify { refresh: bool },
    Status,
    Seeds {
        after: String,
    },
    Load,
    Unload,
    Start {
        batch: usize,
        retry: bool,
        scope: Option<Vec<(i64, String, String)>>,
    },
    Pause,
    Resume,
    Cancel,
    Search {
        query: crate::semantic::Search,
    },
}

#[tauri::command]
pub async fn semantic_library(
    state: State<'_, Desktop>,
    supervisor: State<'_, Arc<crate::ai_worker::Supervisor>>,
    jobs: State<'_, Arc<crate::semantic::Jobs>>,
    library: String,
    request: SemanticRequest,
) -> std::result::Result<serde_json::Value, String> {
    let catalogs = state.catalogs.clone();
    let worker = supervisor.inner().clone();
    let jobs = jobs.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        response((|| {
            let mut db = catalogs.library(&library)?;
            match request {
                SemanticRequest::Classify { refresh } => crate::semantic::classification::read(&mut db, &worker, refresh),
                SemanticRequest::Seeds { after } => crate::semantic::seeds(&db, &after),
                SemanticRequest::Status => jobs.status(&db, &library),
                SemanticRequest::Load => Ok(worker.semantic(serde_json::json!({"action":"load"}))?),
                SemanticRequest::Unload => {
                    if jobs.busy() {
                        return Err("pause_index_first".into());
                    }
                    Ok(worker.semantic(serde_json::json!({"action":"unload"}))?)
                }
                SemanticRequest::Search { query } => {
                    crate::semantic::search(&mut db, &worker, query)
                }
                SemanticRequest::Start {
                    batch,
                    retry,
                    scope,
                } => {
                    if scope.is_some() {
                        jobs.start_scoped(catalogs, library, worker, batch, retry, scope)?;
                    } else {
                        jobs.start(catalogs, library, worker, batch, retry)?;
                    }
                    Ok(serde_json::Value::Null)
                }
                SemanticRequest::Resume => {
                    jobs.resume(catalogs, library, worker)?;
                    Ok(serde_json::Value::Null)
                }
                SemanticRequest::Pause | SemanticRequest::Cancel => {
                    if matches!(request, SemanticRequest::Cancel) {
                        jobs.cancel(&db, &library)?;
                    } else {
                        jobs.interrupt(&library, true)?;
                    }
                    Ok(serde_json::Value::Null)
                }
            }
        })())
    })
    .await
    .map_err(|_| "semantic_task_failed".to_owned())?
}
