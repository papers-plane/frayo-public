use std::{
    ffi::c_void,
    ptr::{null, null_mut},
};
use tauri::Url;
use windows_sys::Win32::Networking::WinHttp::*;

const NETWORK: &str = "暂时无法连接官方下载源，请检查网络和系统代理后重试。已保留下载进度。";
const SOURCE: &str = "下载地址不在受信任的官方来源内。";
type Raw = *mut c_void;

struct Handle(Raw);
impl Handle {
    fn new(ptr: Raw) -> Result<Self, String> {
        if ptr.is_null() {
            Err(win_error())
        } else {
            Ok(Self(ptr))
        }
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            WinHttpCloseHandle(self.0);
        }
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

pub(super) fn trusted(url: &Url, redirected: bool) -> bool {
    let host = url.host_str().unwrap_or("");
    url.scheme() == "https"
        && url.fragment().is_none()
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && (matches!(
            host,
            "www.python.org"
                | "download.microsoft.com"
                | "files.pythonhosted.org"
                | "download-r2.pytorch.org"
                | "download.pytorch.org"
                | "huggingface.co"
        ) || (redirected && (host.ends_with(".hf.co") || host.ends_with(".huggingface.co"))))
}

fn header(request: &Handle, key: u32) -> Result<String, String> {
    let mut buf = vec![0u16; 16384];
    let mut len = (buf.len() * 2) as u32;
    if unsafe {
        WinHttpQueryHeaders(
            request.0,
            key,
            null(),
            buf.as_mut_ptr().cast(),
            &mut len,
            null_mut(),
        )
    } == 0
    {
        return Err(win_error());
    }
    String::from_utf16(&buf[..len as usize / 2]).map_err(|_| NETWORK.into())
}

// No implicit redirects. Recheck every hop before issuing a GET. Synchronous
// requests live only on the installer thread. Child handles drop before parents.
pub(super) struct Response {
    request: Handle,
    _connection: Handle,
    _session: Handle,
    pub offset: u64,
    pub validator: Option<[u8; 32]>,
    remaining: std::cell::Cell<u64>,
}
impl Response {
    pub fn open(source: &str, offset: u64, size: u64) -> Result<Self, String> {
        if size == 0 || offset >= size {
            return Err(RANGE.into());
        }
        let mut url = Url::parse(source).map_err(|_| SOURCE)?;
        let session = Handle::new(unsafe {
            WinHttpOpen(
                wide("FRAYO-Setup/0.9").as_ptr(),
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                null(),
                null(),
                0,
            )
        })?;
        if unsafe {
            WinHttpSetTimeouts(
                session.0,
                15000,
                25000,
                30000,
                if size >= 50_000_000 { 120000 } else { 45000 },
            )
        } == 0
        {
            return Err(win_error());
        }
        for hop in 0..6 {
            super::checkpoint()?;
            if !trusted(&url, hop > 0) {
                return Err(SOURCE.into());
            }
            let connection = Handle::new(unsafe {
                WinHttpConnect(
                    session.0,
                    wide(url.host_str().ok_or(SOURCE)?).as_ptr(),
                    443,
                    0,
                )
            })?;
            let target = wide(&match url.query() {
                Some(q) => format!("{}?{q}", url.path()),
                None => url.path().to_owned(),
            });
            let request = Handle::new(unsafe {
                WinHttpOpenRequest(
                    connection.0,
                    wide("GET").as_ptr(),
                    target.as_ptr(),
                    null(),
                    null(),
                    null(),
                    WINHTTP_FLAG_SECURE | WINHTTP_FLAG_ESCAPE_DISABLE,
                )
            })?;
            let policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
            let mut headers = String::from("Accept-Encoding: identity\r\n");
            if offset > 0 {
                headers.push_str(&format!("Range: bytes={offset}-\r\n"))
            }
            let headers = wide(&headers);
            unsafe {
                if WinHttpSetOption(
                    request.0,
                    WINHTTP_OPTION_REDIRECT_POLICY,
                    (&policy as *const u32).cast(),
                    4,
                ) == 0
                    || WinHttpSendRequest(
                        request.0,
                        headers.as_ptr(),
                        headers.len() as u32 - 1,
                        null(),
                        0,
                        0,
                        0,
                    ) == 0
                    || WinHttpReceiveResponse(request.0, null_mut()) == 0
                {
                    return Err(win_error());
                }
            }
            let start = match header(&request, WINHTTP_QUERY_STATUS_CODE)?.as_str() {
                "301" | "302" | "303" | "307" | "308" => {
                    url = url
                        .join(&header(&request, WINHTTP_QUERY_LOCATION)?)
                        .map_err(|_| SOURCE)?;
                    continue;
                }
                "429" | "503" => {
                    let secs = header(&request, WINHTTP_QUERY_RETRY_AFTER)
                        .ok()
                        .and_then(|v| retry_seconds(&v))
                        .unwrap_or(0);
                    if secs > 120 {
                        return Err("官方源要求稍后重试，请保留下载进度。".into());
                    }
                    DELAY.set(secs as u32);
                    return Err(SOURCE_BUSY.into());
                }
                status => response_start(status, offset, size, || {
                    header(&request, WINHTTP_QUERY_CONTENT_RANGE)
                })?,
            };
            use sha2::{Digest, Sha256};
            let validator = header(&request, WINHTTP_QUERY_ETAG)
                .ok()
                .filter(|tag| tag.starts_with('"') && tag.ends_with('"'))
                .map(|v| Sha256::digest(v.as_bytes()).into());
            return Ok(Self {
                validator,
                request,
                _connection: connection,
                _session: session,
                offset: start,
                remaining: std::cell::Cell::new(size - start),
            });
        }
        Err(SOURCE.into())
    }
    pub fn read(&self, buf: &mut [u8]) -> Result<usize, String> {
        if buf.is_empty() {
            return Ok(0);
        }
        let mut n = 0;
        if unsafe {
            WinHttpReadData(
                self.request.0,
                buf.as_mut_ptr().cast(),
                buf.len() as u32,
                &mut n,
            )
        } == 0
        {
            return Err(win_error());
        }
        self.remaining
            .set(after_read(self.remaining.get(), n as u64)?);
        Ok(n as usize)
    }
}

const TIMEOUT: &str = "连接或下载超时。已保留进度，可稍后重试。";
const INTERRUPTED: &str = "下载提前中断。已保留进度，重试将继续下载。";
const TLS: &str = "无法验证安全连接。请检查系统时间和公司网络证书，或使用离线组件。";
const PROXY: &str = "系统代理不可用或需要验证。请检查 Windows 代理设置，或使用离线组件。";
const RANGE: &str = "下载源未正确响应续传请求。请重试，仍失败时可清理下载缓存。";
const SOURCE_BUSY: &str = "官方下载源暂时繁忙。已保留进度，请稍后重试。";

fn win_error() -> String {
    let code = std::io::Error::last_os_error()
        .raw_os_error()
        .unwrap_or_default() as u32;
    describe(code).into()
}

fn describe(code: u32) -> &'static str {
    match code {
        ERROR_WINHTTP_TIMEOUT => TIMEOUT,
        ERROR_WINHTTP_SECURE_FAILURE
        | ERROR_WINHTTP_SECURE_FAILURE_PROXY
        | ERROR_WINHTTP_SECURE_CHANNEL_ERROR
        | ERROR_WINHTTP_SECURE_CERT_CN_INVALID
        | ERROR_WINHTTP_SECURE_CERT_DATE_INVALID
        | ERROR_WINHTTP_SECURE_INVALID_CA
        | ERROR_WINHTTP_SECURE_CERT_REVOKED
        | ERROR_WINHTTP_SECURE_CERT_REV_FAILED
        | ERROR_WINHTTP_SECURE_INVALID_CERT
        | ERROR_WINHTTP_SECURE_CERT_WRONG_USAGE => TLS,
        ERROR_WINHTTP_BAD_AUTO_PROXY_SCRIPT
        | ERROR_WINHTTP_UNABLE_TO_DOWNLOAD_SCRIPT
        | ERROR_WINHTTP_AUTO_PROXY_SERVICE_ERROR
        | ERROR_WINHTTP_LOGIN_FAILURE => PROXY,
        ERROR_WINHTTP_CANNOT_CONNECT
        | ERROR_WINHTTP_CONNECTION_ERROR
        | ERROR_WINHTTP_NAME_NOT_RESOLVED
        | ERROR_WINHTTP_RESEND_REQUEST => NETWORK,
        _ => "无法读取官方下载响应。请检查系统网络设置，或导入离线组件。",
    }
}

fn response_start(
    status: &str,
    offset: u64,
    size: u64,
    range: impl FnOnce() -> Result<String, String>,
) -> Result<u64, String> {
    match status {
        "200" => Ok(0), // caller replaces the partial file, never appends a complete response
        "206"
            if range().ok().as_deref() == Some(&format!("bytes {offset}-{}/{size}", size - 1)) =>
        {
            Ok(offset)
        }
        "206" | "416" => Err(RANGE.into()),
        "407" => Err(PROXY.into()),
        "401" | "403" => Err("官方源拒绝访问。请检查公司网络权限，或导入离线组件。".into()),
        "408" => Err(TIMEOUT.into()),
        "500" | "502" | "503" | "504" => Err(SOURCE_BUSY.into()),
        "429" => Err("官方源限制了请求频率，请稍后再试。".into()),
        _ => Err("官方组件暂时不可用，请检查应用版本或选用离线组件。".into()),
    }
}

fn after_read(remaining: u64, n: u64) -> Result<u64, String> {
    if n == 0 && remaining > 0 {
        return Err(INTERRUPTED.into());
    }
    remaining
        .checked_sub(n)
        .ok_or_else(|| super::INTEGRITY.to_owned())
}

thread_local! {static DELAY:std::cell::Cell<u32>=const{std::cell::Cell::new(0)};}
fn retry_seconds(v: &str) -> Option<u64> {
    v.trim().parse().ok().or_else(|| {
        Some(
            (chrono::DateTime::parse_from_rfc2822(v).ok()?.timestamp()
                - std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .ok()?
                    .as_secs() as i64
                + 1)
            .max(0) as u64,
        )
    })
}
/// Re-enter fetch with a fresh request. The old handles are already closed, so the
/// saved .part length drives the next Range. Never retry local, TLS or digest failures.
pub(super) fn retry<T>(attempt: impl FnMut() -> Result<T, String>) -> Result<T, String> {
    DELAY.set(0);
    let mut count = 0;
    retry_with(attempt, |base| {
        count += 1;
        let ticks = (base + uuid::Uuid::new_v4().as_bytes()[0] as u32 % 8).max(DELAY.take() * 10);
        super::progress().message = format!(
            "下载中断，约 {} 秒后重试（第 {count}/3 次），可暂停或取消。",
            ticks.div_ceil(10)
        );
        for _ in 0..ticks {
            super::checkpoint()?;
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        super::checkpoint()
    })
}

fn retry_with<T>(
    mut attempt: impl FnMut() -> Result<T, String>,
    mut wait: impl FnMut(u32) -> Result<(), String>,
) -> Result<T, String> {
    for ticks in [10, 20, 40] {
        match attempt() {
            Err(message)
                if [NETWORK, TIMEOUT, INTERRUPTED, SOURCE_BUSY].contains(&message.as_str()) =>
            {
                wait(ticks)?
            }
            result => return result,
        }
    }
    attempt()
}

#[cfg(test)]
mod recovery {
    use super::*;

    #[test]
    fn never_append_a_full_or_misaligned_response() {
        assert_eq!(response_start("200", 2, 8, || unreachable!()).unwrap(), 0);
        assert_eq!(
            response_start("206", 2, 8, || Ok("bytes 2-7/8".into())).unwrap(),
            2
        );
        for invalid in ["bytes 0-7/8", "bytes 2-9/10", "bytes 2-7/*", "bytes 2-6/8"] {
            assert_eq!(
                response_start("206", 2, 8, || Ok(invalid.into())).unwrap_err(),
                RANGE
            );
        }
        assert_eq!(after_read(4, 2), Ok(2));
        assert_eq!(after_read(2, 0).unwrap_err(), INTERRUPTED);
        assert!(after_read(2, 3).is_err());
        assert_eq!(after_read(0, 0), Ok(0));
    }

    #[test]
    fn retry_only_transient_failures_and_honor_cancel() {
        let mut calls = 0;
        let result = retry_with(
            || {
                calls += 1;
                match calls {
                    1 => Err(describe(ERROR_WINHTTP_TIMEOUT).into()),
                    2 => Err(INTERRUPTED.into()),
                    _ => Ok(42),
                }
            },
            |_| Ok(()),
        );
        assert_eq!(result, Ok(42));
        assert_eq!(calls, 3);
        for error in [
            describe(ERROR_WINHTTP_SECURE_FAILURE),
            PROXY,
            super::super::INTEGRITY,
            super::super::DISK,
            super::super::SPACE,
            SOURCE,
            RANGE,
        ] {
            assert_eq!(
                retry_with::<()>(|| Err(error.into()), |_| panic!("unexpected retry")).unwrap_err(),
                error
            );
        }
        assert_eq!(
            retry_with::<()>(|| Err(NETWORK.into()), |_| Err("stop".into())).unwrap_err(),
            "stop"
        );
        let mut waits = vec![];
        assert!(retry_with::<()>(
            || Err(SOURCE_BUSY.into()),
            |n| {
                waits.push(n);
                Ok(())
            }
        )
        .is_err());
        assert_eq!(waits, [10, 20, 40]);
        assert_eq!(retry_seconds("31"), Some(31));
        assert_eq!(retry_seconds("Wed, 21 Oct 2015 07:28:00 GMT"), Some(0));
    }

    #[test]
    fn proxy_and_rate_limit_fail_closed() {
        assert_eq!(
            response_start("407", 0, 3, || unreachable!()).unwrap_err(),
            PROXY
        );
        for status in ["401", "403", "404", "416", "429"] {
            let err = response_start(status, 0, 3, || unreachable!()).unwrap_err();
            assert!(retry_with::<()>(|| Err(err.clone()), |_| panic!("must not retry")).is_err());
        }
        assert!(!trusted(
            &Url::parse("https://huggingface.co/x#fragment").unwrap(),
            false
        ));
        assert!(!trusted(
            &Url::parse("https://x.hf.co.invalid/x").unwrap(),
            true
        ));
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires official HTTPS access, one small pinned wheel"]
fn resume_small_official_file_after_interruption() {
    use std::fs;
    use std::io::Write;
    let m = super::manifest().unwrap();
    let item = m
        .files
        .iter()
        .find(|i| i.path.contains("certifi-") && i.size < 256000)
        .unwrap();
    const CHILD: &str = "FRAYO_TEST_INTERRUPT_AFTER_CHUNK";
    if std::env::var_os(CHILD).is_some() {
        // Exit with the request and partial file still open, before any normal teardown.
        let input = Response::open(&item.url, 0, item.size).unwrap();
        let mut initial = [0u8; 1024];
        let n = input.read(&mut initial).unwrap();
        assert!(n > 0);
        let mut part = fs::File::create_new(format!("{}.part", item.path)).unwrap();
        part.write_all(&initial[..n]).unwrap();
        part.sync_all().unwrap();
        std::process::exit(23);
    }
    let tmp = tempfile::tempdir().unwrap();
    let part = tmp.path().join(format!("{}.part", item.path));
    fs::create_dir_all(part.parent().unwrap()).unwrap();
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .current_dir(tmp.path())
        .env(CHILD, "1")
        .args([
            "--ignored",
            "--exact",
            "ai_setup::http::resume_small_official_file_after_interruption",
        ])
        .status()
        .unwrap();
    assert_eq!(child.code(), Some(23));
    let n = fs::metadata(&part).unwrap().len();
    assert!(n > 0 && n < item.size);
    let resumed = Response::open(&item.url, n, item.size).unwrap();
    println!("requested {n}, accepted {}", resumed.offset);
    drop(resumed);
    retry(|| super::fetch(tmp.path(), item, 0, None)).unwrap();
    assert!(super::verify(&tmp.path().join(&item.path), item).unwrap());
    assert!(!part.exists());
}
