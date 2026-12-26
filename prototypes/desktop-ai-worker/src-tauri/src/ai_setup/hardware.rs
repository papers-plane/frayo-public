use serde::{Deserialize, Serialize};
use std::{
    os::windows::{ffi::OsStrExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    ptr::null_mut,
    sync::OnceLock,
    time::{Duration, Instant},
};
use windows_sys::Win32::{Storage::FileSystem::GetDiskFreeSpaceExW, System::SystemInformation::*};

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Hardware {
    windows: String,
    arch: String,
    cpu: String,
    pub avx2: bool,
    ram_bytes: u64,
    available_bytes: u64,
    gpus: Vec<String>,
    nvidia: Vec<String>,
}

pub(super) fn free(root: &Path) -> Result<u64, String> {
    let mut dir = root;
    while !dir.is_dir() {
        dir = dir.parent().ok_or(super::DISK)?
    }
    let name: Vec<_> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut bytes = 0;
    if unsafe { GetDiskFreeSpaceExW(name.as_ptr(), &mut bytes, null_mut(), null_mut()) } == 0 {
        return Err(super::DISK.into());
    }
    Ok(bytes)
}

fn probe() -> Option<Hardware> {
    let mut path = [0u16; 512];
    let n = unsafe { GetSystemDirectoryW(path.as_mut_ptr(), 512) } as usize;
    if n == 0 || n >= path.len() {
        return None;
    }
    let dir = PathBuf::from(String::from_utf16(&path[..n]).ok()?);
    let mut child=Command::new(dir.join(r"WindowsPowerShell\v1.0\powershell.exe"))
      .current_dir(&dir).creation_flags(0x08000000)
      .args(["-NoLogo","-NoProfile","-NonInteractive","-Command", r#"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$os = Get-CimInstance Win32_OperatingSystem
$nvidia = @()
$gpu = @(Get-CimInstance Win32_VideoController | ForEach-Object { "$($_.Name) · $($_.DriverVersion)" })
if (Test-Path -LiteralPath '.\nvidia-smi.exe') {
  $nvidia = @(& '.\nvidia-smi.exe' --query-gpu=name,memory.total,driver_version --format=csv,noheader | Where-Object { $_ -match 'MiB' })
}
@{windows="$($os.Caption) $($os.Version)"; cpu=[string](Get-CimInstance Win32_Processor | Select-Object -First 1).Name; gpus=$gpu+$nvidia; nvidia=$nvidia} | ConvertTo-Json -Compress
"#]).stdout(Stdio::piped()).stderr(Stdio::null()).stdin(Stdio::null()).spawn().ok()?;
    let start = Instant::now();
    while child.try_wait().ok()?.is_none() {
        if start.elapsed() > Duration::from_secs(8) {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(60));
    }
    serde_json::from_slice(&child.wait_with_output().ok()?.stdout).ok()
}

pub(super) fn inspect() -> Hardware {
    static INFO: OnceLock<Hardware> = OnceLock::new();
    let mut result = INFO.get_or_init(|| probe().unwrap_or_default()).clone();
    result.arch = std::env::consts::ARCH.into();
    #[cfg(target_arch = "x86_64")]
    {
        result.avx2 = std::is_x86_feature_detected!("avx2");
    }
    let mut mem = MEMORYSTATUSEX::default();
    mem.dwLength = std::mem::size_of_val(&mem) as u32;
    if unsafe { GlobalMemoryStatusEx(&mut mem) } != 0 {
        result.ram_bytes = mem.ullTotalPhys;
        result.available_bytes = mem.ullAvailPhys;
    }
    result
}

// A conservative recommendation for device zero, not a readiness check.
// A matching GPU and driver still require a real SigLIP inference pass.
impl Hardware {
    pub(super) fn recommend_cuda(&self) -> bool {
        self.arch == "x86_64"
            && self.ram_bytes >= 8u64 << 30
            && self.nvidia.first().is_some_and(|s| compatible(s))
    }
}
fn compatible(record: &str) -> bool {
    let parts: Vec<_> = record.split(',').map(str::trim).collect();
    let [name, mem, driver] = parts.as_slice() else {
        return false;
    };
    name.contains("RTX")
        && mem
            .strip_suffix(" MiB")
            .and_then(|s| s.parse::<u32>().ok())
            .is_some_and(|v| v >= 4096)
        && driver
            .split_once('.')
            .and_then(|(a, b)| Some((a.parse::<u32>().ok()?, b.parse::<u32>().ok()?)))
            .is_some_and(|v| v >= (570, 65))
}
#[test]
fn recommendations_are_conservative() {
    assert!(compatible("NVIDIA GeForce RTX 4080, 16376 MiB, 621.47"));
    for item in [
        "Intel, 8192 MiB, 621.47",
        "RTX 3060, 8192 MiB, 560.12",
        "RTX, 2000 MiB, 621.47",
        "RTX 4080",
    ] {
        assert!(!compatible(item));
    }
}
