#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod ai_distribution;
#[cfg(windows)]
use ai_distribution::setup_root;
#[cfg(windows)]
mod ai_setup;
mod ai_worker;
mod analysis_store;
mod catalog;
#[cfg(windows)]
mod server;
#[cfg(not(windows))]
mod server {
    #[tauri::command]
    pub fn server_connection() -> Result<(), String> {
        Err("设备授权需要 Windows 凭据管理器".into())
    }
}
mod desktop;
mod diagnostics;
mod telemetry;
mod studio;
#[cfg(windows)]
mod windows_startup;
mod discovery;
mod digests;
mod metadata;
mod migration;
mod photo_page;
#[cfg(windows)]
mod publish;
#[cfg(windows)]
mod renditions;
#[cfg(not(windows))]
mod publish {
    #[tauri::command]
    pub fn publish_start() -> Result<(),String> { Err("发布上传需要 Windows 客户端".into()) }
    #[tauri::command]
    pub fn publish_cancel() -> Result<(),String> { Err("发布上传需要 Windows 客户端".into()) }
    #[tauri::command]
    pub fn publish_pause() -> Result<(),String> { Err("发布上传需要 Windows 客户端".into()) }
    #[tauri::command]
    pub fn publish_status() -> Option<()> { None }
}
mod local_preview;
mod queries;
mod scan;
mod semantic;
mod thumbnails;
mod workflow;
mod workspace_backup;

use std::sync::Arc;
use tauri::Manager;

fn main() {
    #[cfg(windows)]
    windows_startup::install_error_hook();
    let app = tauri::Builder::default()
        .manage(local_preview::Preview::default())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            #[cfg(windows)]
            if app.config().identifier == "com.frayo.ai097.qa" {
                let _ = server::CREDENTIAL_SCOPE.set("AI097QA");
            }
            #[cfg(windows)]
            if app.config().identifier == "com.frayo.beta01" {
                let _ = server::CREDENTIAL_SCOPE.set("Beta01");
            }
            #[cfg(windows)]
            if app.config().identifier == "com.frayo.desktop-personal-preview" {
                let _ = server::CREDENTIAL_SCOPE.set("PersonalPreview");
            }
            #[cfg(all(windows, debug_assertions))]
            let qa_data = if let Some(scope) = match app.config().identifier.as_str() {
                "com.frayo.desktop-round02-qa" => Some("Round02QA"),
                "com.frayo.desktop-sprint02-qa" => Some("Sprint02QA"),
                "com.frayo.desktop-sprint03-qa" => Some("Sprint03QA"),
                "com.frayo.desktop-sprint04-qa" => Some("Sprint04QA"),
                "com.frayo.desktop-sprint05-qa" => Some("Sprint05QA"),
                "com.frayo.desktop-sprint06-qa" => Some("Sprint06QA"),
                "com.frayo.desktop-sprint07-qa" => Some("Sprint07QA"),
                "com.frayo.desktop-sprint08-qa" => Some("Sprint08QA"),
                _ => None,
            } {
                let _ = server::CREDENTIAL_SCOPE.set(scope);
                Some(std::fs::canonicalize(std::env::var_os("FRAYO_DESKTOP_QA_DATA")
                    .ok_or_else(|| std::io::Error::other("Set FRAYO_DESKTOP_QA_DATA to an isolated directory"))?)?)
            } else {
                None
            };
            #[cfg(not(all(windows, debug_assertions)))]
            let qa_data: Option<std::path::PathBuf> = None;
            let data = match &qa_data {
                Some(path) => path.clone(),
                None => app.path().app_local_data_dir()?,
            };
            let (profiles, data) = workspace_backup::Profiles::open(data).map_err(std::io::Error::other)?;
            app.manage(profiles);
            let catalogs = catalog::Catalogs::new(data.clone()).map_err(std::io::Error::other)?;
            #[cfg(all(windows, debug_assertions))]
            if matches!(app.config().identifier.as_str(),
                "com.frayo.desktop-sprint04-qa" | "com.frayo.desktop-sprint05-qa")
            {
                if let Some(path) = std::env::var_os("FRAYO_SPRINT04_SCAN_MANIFEST") {
                    scan::load_qa_manifest(std::path::Path::new(&path)).map_err(std::io::Error::other)?;
                }
            }
            app.manage(Arc::new(semantic::Jobs::default()));
            #[cfg(windows)]
            app.manage(publish::Publisher::new(catalogs.clone()));
            let _ = diagnostics::APP_VERSION.set(app.package_info().version.to_string());
            telemetry::init(catalogs.data_path());
            app.manage(catalogs.clone());
            app.manage(desktop::Desktop::new(catalogs));
            let worker = Arc::new(ai_worker::Supervisor::with_profile(data.join("ai-resume")));
            let skip_qa_ai_restore = qa_data.is_some() &&
                std::env::var_os("FRAYO_DESKTOP_QA_SKIP_AI_RESTORE").is_some_and(|value| value == "1");
            if !skip_qa_ai_restore {
                ai_worker::restore(app.handle(), &worker);
            }
            app.manage(worker);
            #[cfg(all(windows, debug_assertions))]
            if let Some(path) = qa_data {
                tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                    .data_directory(path.join("webview"))
                    .build()?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Stop the local interpreter before WebView teardown can delay RunEvent::Exit.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                window.state::<Arc<ai_worker::Supervisor>>().stop();
            }
        })
        .invoke_handler(tauri::generate_handler![
            local_preview::preview_manage,
            ai_setup::ai_setup_status,
            ai_setup::ai_setup_action,
            ai_setup::ai_cache::ai_cache_manage,
            ai_worker::ai_worker_start,
            ai_worker::ai_worker_stop,
            ai_worker::ai_worker_health,
            ai_worker::ai_worker_configuration,
            ai_worker::ai_worker_verify,
            ai_worker::ai_worker_task,
            ai_worker::ai_worker_cancel,
            ai_worker::ai_worker_pick_image,
            desktop::publication_history,
            desktop::semantic_library,
            desktop::explore,
            desktop::workflow_page,
            desktop::workflow_edit,
            server::server_connection,
            telemetry::diagnostic_session,
            diagnostics::generate_diagnostic,
            diagnostics::open_diagnostics,
            diagnostics::upload_diagnostic,
            publish::publish_start,
            publish::publish_pause,
            publish::publish_cancel,
            publish::publish_status,
            studio::studio_albums,
            studio::studio_legacy_review,
            desktop::profile,
            desktop::create_library,
            desktop::rename_library,
            desktop::select_library,
            desktop::bind_folders,
            desktop::unbind_folder,
            desktop::library_sources,
            desktop::studio_incoming,
            desktop::library_photo_page,
            desktop::start_scan,
            desktop::pause_scan,
            desktop::start_thumbnails,
            desktop::thumbnail_preview,
            workspace_backup::workspace_data_location,
            workspace_backup::workspace_backup,
            workspace_backup::workspace_restore,
            workspace_backup::workspace_select_default,
            workspace_backup::workspace_open_directory,
            desktop::preview_cache_usage,
            desktop::preview_cache_budget,
            desktop::duplicate_groups,
            desktop::photo_metadata,
            desktop::photo_detail,
        ])
        .build(tauri::generate_context!());
    match app {
        Ok(app) => {
            #[cfg(windows)]
            if app.config().identifier == "com.frayo.desktop-personal-preview" {
                if let Err(error) = windows_startup::hold_profile_lock(&app) {
                    windows_startup::show_error(&error);
                    std::process::exit(1);
                }
            }
            app.run(|app, event| {
                #[cfg(windows)]
                if matches!(event, tauri::RunEvent::Ready) {
                    windows_startup::mark_ready();
                }
                if matches!(event, tauri::RunEvent::Exit) {
                    app.state::<Arc<ai_worker::Supervisor>>().stop();
                }
            })
        }
        Err(error) => {
            #[cfg(windows)]
            windows_startup::show_error(&error);
            #[cfg(not(windows))]
            eprintln!("FRAYO 启动失败：{error}");
            std::process::exit(1);
        }
    }
}
