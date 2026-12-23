use crate::catalog::Catalogs;
use crate::telemetry;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Cursor, Write},
    path::Path,
    sync::Mutex,
};
use tauri::State;
use zip::{write::SimpleFileOptions, ZipWriter};

pub static APP_VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();

struct Ticket {
    partition: String,
    id: String,
    origin: String,
    bytes: Vec<u8>,
}
static LAST: Mutex<Option<Ticket>> = Mutex::new(None);
// Free text stays in the editor. Only known symptom phrases can leave it.
fn description(input: &str) -> String {
    let terms=regex::Regex::new("无法登录|无法连接|上传失败|上传中断|无法续传|一直等待|反复重试|限流|超时|无法发布|未显示|页面空白|启动失败|闪退|卡顿|重启后|偶尔|每次|其他问题").unwrap();
    let mut out = Vec::new();
    for m in terms.find_iter(input) {
        if !out.contains(&m.as_str()) {
            out.push(m.as_str());
        }
    }
    if out.is_empty() {
        "其他问题".into()
    } else {
        out.join("，")
    }
}

fn generate(root: &Path, origin: String, kind: String, input: String) -> Result<Value, String> {
    if !["connection", "upload", "gallery", "other"].contains(&kind.as_str())
        || input.trim().is_empty()
        || input.len() > 4096
    {
        return Err("请填写问题类型与描述".into());
    }
    let partition = telemetry::scope(&origin);
    let mut report = telemetry::collect(root, &partition)?;
    let id = uuid::Uuid::new_v4().to_string();
    report["id"] = json!(id);
    report["kind"] = json!(kind);
    report["description"] = json!(description(&input));
    report["version"] = json!(APP_VERSION
        .get()
        .map(String::as_str)
        .unwrap_or(env!("CARGO_PKG_VERSION")));
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(
        "report.json",
        SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored),
    )
    .map_err(|_| "无法创建 ZIP")?;
    zip.write_all(report.to_string().as_bytes())
        .map_err(|_| "无法压缩")?;
    let bytes = zip.finish().map_err(|_| "打包失败")?.into_inner();
    if bytes.len() > 65536 {
        return Err("诊断包过大".into());
    }
    let dir = root.join("diagnostics");
    fs::create_dir_all(&dir).map_err(|_| "无法创建目录")?;
    let mut file =
        fs::File::create_new(dir.join(format!("{id}.zip"))).map_err(|_| "无法创建文件")?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "保存失败")?;
    *LAST.lock().map_err(|_| "无法缓存")? = Some(Ticket {
        id,
        origin,
        bytes,
        partition,
    });
    Ok(report)
}

#[tauri::command]
pub fn generate_diagnostic(
    catalogs: State<'_, Catalogs>,
    origin: String,
    kind: String,
    input: String,
) -> Result<Value, String> {
    generate(catalogs.data_path(), origin, kind, input)
}

#[tauri::command]
pub fn open_diagnostics(catalogs: State<'_, Catalogs>) -> Result<(), String> {
    std::process::Command::new(if cfg!(windows) {
        "explorer.exe"
    } else {
        "xdg-open"
    })
    .arg(catalogs.data_path().join("diagnostics"))
    .spawn()
    .map(|_| ())
    .map_err(|_| "无法打开目录".into())
}

#[tauri::command]
pub async fn upload_diagnostic(id: String, origin: String, confirmed: bool) -> Result<(), String> {
    if !confirmed {
        return Err("请先确认内容".into());
    }
    #[cfg(not(windows))]
    return Err("当前平台仅支持本地保存".into());
    #[cfg(windows)]
    tauri::async_runtime::spawn_blocking(move || {
        use crate::server;
        use base64::Engine;
        let address = server::origin(&origin)?;
        let bytes = LAST
            .lock()
            .map_err(|_| "缓存异常")?
            .as_ref()
            .filter(|t| {
                t.id == id
                    && t.origin == address
                    && t.partition != "offline"
                    && t.partition == telemetry::scope(&address)
            })
            .ok_or("请重新生成诊断包")?
            .bytes
            .clone();
        let caps = server::request(&address, "GET", "capabilities", false, None)?;
        if caps["mode"] != "hosted" || caps["diagnostics"] != 2 {
            return Err("该服务仅支持本地保存".into());
        }
        let result = server::request(
            &address,
            "POST",
            "desktop/diagnostics",
            true,
            Some(json!({"archive":base64::engine::general_purpose::STANDARD.encode(bytes)})),
        )?;
        if result["id"] != id {
            return Err("未收到工单确认".into());
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|_| "上传失败")?
}

#[test]
fn safe_archive() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    let db = telemetry::open(&dir).unwrap();
    let task = uuid::Uuid::new_v4().to_string();
    for i in 0..150 {
        let event = json!({"status":if i==4{"error"}else{"ok"},"uploadTaskId":task,"httpStatus":if i==4{503}else{200}});
        db.execute(
            "INSERT INTO timeline VALUES(unixepoch()*1000,'offline',?)",
            [event.to_string()],
        )
        .unwrap();
    }
    db.execute("INSERT INTO timeline VALUES((unixepoch()-604801)*1000,'offline','expired'),(unixepoch()*1000,'other','private')",[]).unwrap();
    drop(db);
    let v = generate(
        &dir,
        String::new(),
        "upload".into(),
        "上传失败 GPS 密码 Token 邀请码 EXIF /private/abc.jpg 37.987 标注".into(),
    )
    .unwrap();
    assert_eq!(v["description"], "上传失败");
    assert_eq!(v["events"].as_array().unwrap().len(), 120);
    assert_eq!(v["events"][4]["httpStatus"], 503);
    assert_eq!(
        v["events"][4]["uploadTaskId"],
        v["events"][3]["uploadTaskId"]
    );
    assert!(!v.to_string().contains(&task));
    let mut zip = zip::ZipArchive::new(
        fs::File::open(dir.join(format!("diagnostics/{}.zip", v["id"].as_str().unwrap()))).unwrap(),
    )
    .unwrap();
    assert_eq!(zip.len(), 1);
    assert_eq!(
        serde_json::from_reader::<_, Value>(zip.by_name("report.json").unwrap()).unwrap(),
        v
    );
    drop(zip);
    fs::remove_dir_all(dir).unwrap();
}
