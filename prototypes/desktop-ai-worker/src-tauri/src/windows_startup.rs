use std::{
    error::Error,
    fmt::Display,
    fs::{File, OpenOptions, TryLockError},
    io,
    path::Path,
    ptr,
    sync::atomic::{AtomicBool, Ordering},
};

use tauri::Manager;
use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};

static STARTING: AtomicBool = AtomicBool::new(true);

pub fn install_error_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        previous(info);
        // Tauri 2.13 panics if its window setup fails during the Ready event.
        if STARTING.swap(false, Ordering::Relaxed) {
            show_error(info);
        }
    }));
}

pub fn mark_ready() {
    STARTING.store(false, Ordering::Relaxed);
}

pub fn hold_profile_lock(app: &tauri::App) -> Result<(), Box<dyn Error>> {
    let root = app.path().app_local_data_dir()?;
    app.manage(lock_profile(&root)?);
    Ok(())
}

fn lock_profile(root: &Path) -> io::Result<File> {
    std::fs::create_dir_all(root)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("desktop.lock"))?;
    // Windows releases this handle's exclusive lock after a crash or normal exit.
    match lock.try_lock() {
        Ok(()) => Ok(lock),
        Err(TryLockError::WouldBlock) => Err(io::Error::other("FRAYO 已经打开。请返回已有窗口。")),
        Err(TryLockError::Error(error)) => Err(error),
    }
}

pub fn show_error(error: &dyn Display) {
    let title: Vec<u16> = "FRAYO".encode_utf16().chain([0]).collect();
    let message: Vec<u16> =
        format!("无法打开 FRAYO。请检查是否已有 FRAYO 窗口，确认资料目录可访问后再试。\n\n{error}")
            .encode_utf16()
            .chain([0])
            .collect();
    // The strings are null-terminated and remain valid until the dialog closes.
    unsafe {
        MessageBoxW(ptr::null_mut(), message.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn another_instance_can_start_after_the_lock_handle_drops() {
        let profile = tempfile::tempdir().unwrap();
        let first = lock_profile(profile.path()).unwrap();
        assert!(lock_profile(profile.path()).is_err());
        drop(first);
        assert!(lock_profile(profile.path()).is_ok());
    }
}
