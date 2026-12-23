use serde::Deserialize;
use serde_json::{json, Value};
use std::io::Write;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use uuid::Uuid;
use windows_sys::Win32::Security::Credentials::*;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    Release {
        site: String,
        gallery: String,
        release: String,
    },
    LiveItem {
        site: String,
        gallery: String,
    },
    Open {
        site: Option<String>,
        gallery: Option<String>,
    },
    Configure,
    Probe,
    Ready,
    Register {
        login: String,
        password: String,
        code: String,
        name: String,
    },
    Pair {
        login: String,
        password: String,
        label: String,
    },
    Sites,
    Galleries {
        site: String,
    },
    VerifyBinding {
        site: String,
        gallery: String,
        library: String,
    },
    Bind {
        site: String,
        gallery: String,
        library: String,
    },
    Devices,
    Revoke {
        device: String,
    },
    Forget,
}

pub(crate) fn origin(value: &str) -> Result<String, String> {
    let url = tauri::Url::parse(value).map_err(|_| "服务器地址无效")?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
    if !(url.scheme() == "https" || local && url.scheme() == "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || url.host_str().is_none()
    {
        return Err("请使用 HTTPS 站点根地址，本机回环可使用 HTTP".into());
    }
    Ok(url.origin().ascii_serialization())
}

pub static CREDENTIAL_SCOPE: std::sync::OnceLock<&str> = std::sync::OnceLock::new();

fn key(origin: &str) -> Vec<u16> {
    let scope = CREDENTIAL_SCOPE.get().copied().unwrap_or("E2E1");
    format!("FRAYO/{scope}/{origin}\0").encode_utf16().collect()
}

pub(crate) fn read_token(origin: &str) -> Result<String, String> {
    #[cfg(test)]
    if origin.starts_with("https://127.0.0.1:") {
        if let Ok(token) = std::env::var("FRAYO_TEST_DEVICE") {
            return Ok(token);
        }
    }
    let mut ptr = std::ptr::null_mut();
    unsafe {
        if CredReadW(key(origin).as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
            return Err("请先登录并配对此设备".into());
        }
        let c = &*ptr;
        let result = if c.CredentialBlobSize == 64 && !c.CredentialBlob.is_null() {
            String::from_utf8(std::slice::from_raw_parts(c.CredentialBlob, 64).to_vec()).ok()
        } else {
            None
        };
        CredFree(ptr.cast());
        result.ok_or_else(|| "Windows 凭据无效，请重新配对".into())
    }
}

fn save_token(origin: &str, token: &str) -> Result<(), String> {
    if token.len() != 64
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err("服务器返回无效设备凭据".into());
    }
    let mut target = key(origin);
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_mut_ptr(),
        CredentialBlobSize: token.len() as u32,
        CredentialBlob: token.as_ptr() as *mut u8,
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    if unsafe { CredWriteW(&credential, 0) } == 0 {
        return Err("Windows 凭据管理器写入失败".into());
    }
    Ok(())
}

// Windows inbox curl uses Schannel. Secrets enter the child via its anonymous input pipe.
pub(crate) fn quote(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\r', "\\r")
        .replace('\n', "\\n")
}

pub(crate) fn request_raw(
    origin: &str,
    method: &str,
    path: &str,
    auth: bool,
    data: Option<Value>,
) -> Result<Reply, String> {
    let mut config = String::new();
    if auth {
        config.push_str(&format!(
            "header = \"Authorization: Bearer {}\"\n",
            quote(&read_token(origin)?)
        ));
    }
    if let Some(data) = data {
        config.push_str(&format!(
            "header = \"Content-Type: application/json\"\ndata-binary = \"{}\"\n",
            quote(&data.to_string())
        ));
    }
    let url = format!("{origin}/api/v1/{path}");
    call_curl(&url, method, &config, 30)
}

pub(crate) type Reply = (String, String, String);

// Accept delta-seconds or HTTP-date. Never retry earlier than requested.
pub(crate) fn retry_delay(header: &str, attempt: u32, now: i64) -> Option<u64> {
    let value = header.trim();
    let delay = if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) {
        value.parse().ok()?
    } else if let Ok(date) = chrono::DateTime::parse_from_rfc2822(value) {
        date.timestamp().saturating_sub(now).max(0) as u64
    } else {
        2 << attempt
    };
    (delay <= 120).then_some(delay.max(1))
}

pub(crate) fn now_seconds() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default().as_secs() as i64
}

pub(crate) fn request(origin: &str, method: &str, path: &str, auth: bool, data: Option<Value>)
    -> Result<Value, String> {
    let mut attempt = 0;
    loop {
        let (code, body, header) = request_raw(origin, method, path, auth, data.clone())?;
        if code != "429" || path != "desktop/devices" || method != "POST" || attempt >= 2 {
            return decode(&code, &body);
        }
        let delay = retry_delay(&header, attempt, now_seconds()).ok_or("请稍后重新登录")?;
        std::thread::sleep(std::time::Duration::from_secs(delay));
        attempt += 1;
    }
}

pub(crate) fn decode(code: &str, body: &str) -> Result<Value, String> {
    match code {
        "204" => Ok(Value::Null),
        "200" | "201" => serde_json::from_str(body).map_err(|_| "响应无效".into()),
        "401" => Err("401 身份验证失败、凭据已撤销或过期".into()),
        _ => Err(format!("服务器拒绝请求 HTTP {code}")),
    }
}

pub(crate) fn call_curl(
    url: &str,
    method: &str,
    config: &str,
    timeout: u32,
) -> Result<Reply, String> {
    call_curl_with_exit_code(url, method, config, timeout).0
}

pub(crate) fn call_curl_with_exit_code(
    url: &str,
    method: &str,
    config: &str,
    timeout: u32,
) -> (Result<Reply, String>, Option<i32>) {
    let start=std::time::Instant::now();
    let mut exit_code = None;
    let result=transfer(url,method,config,timeout,&mut exit_code);
    crate::telemetry::http(url,method,start,&result);
    (result, exit_code)
}

fn transfer(url:&str,method:&str,config:&str,timeout:u32,exit_code:&mut Option<i32>)->Result<Reply,String>{
    let curl =
        std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("Windows 系统目录不可用")?)
            .join("System32")
            .join("curl.exe");
    #[cfg(test)]
    let config = if url.starts_with("https://127.0.0.1:") {
        match std::env::var("FRAYO_TEST_CA") {
            Ok(ca) => format!("cacert = \"{}\"\n{config}", quote(&ca)),
            Err(_) => config.to_string(),
        }
    } else { config.to_string() };
    let mut child = Command::new(curl)
        .args([
            "--disable",
            "--silent",
            "--max-time",
            &timeout.to_string(),
            "--max-filesize",
            "1048576",
            "--noproxy",
            "localhost,127.0.0.1,::1",
            "--write-out",
            "\n%header{retry-after}\n%{http_code}",
            "--request",
            method,
            "--config",
            "-",
        ])
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动 Windows HTTP 客户端")?;
    child
        .stdin
        .take()
        .ok_or("请求失败")?
        .write_all(format!("{config}url = \"{}\"\n", quote(url)).as_bytes())
        .map_err(|_| "连接中断")?;
    let result = child.wait_with_output().map_err(|_| "连接中断")?;
    *exit_code = result.status.code();
    if result.status.code() == Some(28) {
        return Err("连接或传输超时，可重试并继续已校验的任务".into());
    }
    if !result.status.success() {
        return Err(format!(
            "HTTP 连接中断（curl {}），可继续本地整理",
            result.status
        ));
    }
    let raw = String::from_utf8(result.stdout).map_err(|_| "响应无效")?;
    let (body, code) = raw.rsplit_once('\n').ok_or("响应无效")?;
    let (body, retry) = body.rsplit_once('\n').ok_or("响应头无效")?;
    Ok((code.into(), body.into(), retry.into()))
}

fn id(value: &str) -> Result<Uuid, String> {
    Uuid::parse_str(value).map_err(|_| "目标 ID 无效".into())
}

fn execute(server: String, action: Action) -> Result<Value, String> {
    let origin = origin(&server)?;
    match action {
        Action::Release {
            site,
            gallery,
            release,
        } => request(
            &origin,
            "GET",
            &format!(
                "sites/{}/galleries/{}/releases/{}",
                id(&site)?,
                id(&gallery)?,
                id(&release)?
            ),
            true,
            None,
        ),
        Action::LiveItem { site, gallery } => request(
            &origin,
            "GET",
            &format!(
                "visitor/sites/{}/galleries/{}?include_items=true",
                id(&site)?,
                id(&gallery)?
            ),
            false,
            None,
        ),
        Action::Open { site, gallery } => {
            let path = match (site, gallery) {
                (Some(s), Some(g)) => format!("/gallery/sites/{}/galleries/{}", id(&s)?, id(&g)?),
                _ => "/admin/".to_owned(),
            };
            std::process::Command::new("explorer.exe")
                .arg(format!("{origin}{path}"))
                .spawn()
                .map_err(|_| "浏览器未打开")?;
            Ok(Value::Null)
        }
        Action::Configure => Ok(json!(origin)),
        Action::Ready => request(&origin, "GET", "ready", false, None),
        Action::Register { login, password, code, name } => request(
            &origin, "POST", "desktop/register", false,
            Some(json!({"login":login, "password":password, "setupCode":code, "siteName":name})),
        ),
        Action::Probe => {
            let capabilities = request(&origin, "GET", "capabilities", false, None)?;
            if capabilities["apiMajor"] != 1 || capabilities["desktopPairing"] != 1 {
                return Err("服务器版本不兼容".into());
            }
            Ok(capabilities)
        }
        Action::Pair {
            login,
            password,
            label,
        } => {
            let result = request(
                &origin,
                "POST",
                "desktop/devices",
                read_token(&origin).is_ok(),
                Some(json!({ "login":login,"password":password,"label":label })),
            )?;
            save_token(&origin, result["token"].as_str().ok_or("缺少设备凭据")?)?;
            Ok(json!({"deviceId":result["deviceId"],"accountId":result["accountId"]}))
        }
        Action::Forget => {
            if unsafe { CredDeleteW(key(&origin).as_ptr(), CRED_TYPE_GENERIC, 0) } == 0
                && std::io::Error::last_os_error().raw_os_error() != Some(1168)
            {
                return Err("Windows 凭据删除失败".into());
            }
            Ok(Value::Null)
        }
        Action::Sites => request(&origin, "GET", "desktop/sites", true, None),
        Action::Devices => request(&origin, "GET", "desktop/devices", true, None),
        Action::Revoke { device } => request(
            &origin,
            "DELETE",
            &format!("desktop/devices/{}", id(&device)?),
            true,
            None,
        ),
        Action::Galleries { site } => request(
            &origin,
            "GET",
            &format!("desktop/sites/{}/galleries", id(&site)?),
            true,
            None,
        ),
        Action::VerifyBinding {
            site,
            gallery,
            library,
        } => request(
            &origin,
            "GET",
            &format!(
                "desktop/sites/{}/galleries/{}/libraries/{}",
                id(&site)?,
                id(&gallery)?,
                id(&library)?
            ),
            true,
            None,
        ),
        Action::Bind {
            site,
            gallery,
            library,
        } => request(
            &origin,
            "PUT",
            &format!(
                "desktop/sites/{}/galleries/{}/libraries/{}",
                id(&site)?,
                id(&gallery)?,
                id(&library)?
            ),
            true,
            None,
        ),
    }
}

#[tauri::command]
pub async fn server_connection(server: String, action: Action) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || execute(server, action))
        .await
        .map_err(|_| "连接任务中断".to_string())?
}

#[test]
fn bounded_retry_after() {
    assert_eq!(retry_delay("7",0,0),Some(7));
    assert_eq!(retry_delay("Thu, 01 Jan 1970 00:00:11 GMT",1,3),Some(8));
    assert_eq!(retry_delay("",0,0),Some(2));
    assert_eq!(retry_delay("bad",1,0),Some(4));
    assert_eq!(retry_delay("121",0,0),None);
    assert_eq!(retry_delay("0",0,0),Some(1));
}
