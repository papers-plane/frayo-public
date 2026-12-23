use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::Instant,
};
use uuid::Uuid;

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static ACTIVE: Mutex<Option<(String, String)>> = Mutex::new(None);
static LOST: AtomicBool = AtomicBool::new(false);
pub fn init(root: &Path) {
    let _ = ROOT.set(root.to_owned());
}
pub fn scope(origin: &str) -> String {
    #[cfg(windows)]
    if let Ok(token) = crate::server::read_token(origin) {
        // Local partition only. Never write credentials or the partition key to an archive.
        use sha2::{Digest, Sha256};
        return Sha256::digest(format!("{origin}\0{token}").as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
    }
    "offline".into()
}
#[tauri::command]
pub fn diagnostic_session(origin: String) {
    let id = scope(&origin);
    if let Ok(mut value) = ACTIVE.lock() {
        *value = Some((origin, id));
    }
    event("Application", "session", "ok", None, None, 0);
}

#[derive(Clone)]
struct Context {
    partition: String,
    trace: String,
    job: Option<String>,
    resource: Option<String>,
    retry: u32,
}
thread_local! {static LOCAL:RefCell<Option<Context>>=const {RefCell::new(None)};}
pub struct Task;
impl Drop for Task {
    fn drop(&mut self) {
        LOCAL.with(|c| c.replace(None));
    }
}
pub fn task(origin: &str, job: &str, resource: &str) -> Task {
    let partition = scope(origin);
    let mut retry = 0;
    if let Some(db) = ROOT.get().and_then(|root| open(root).ok()) {
        retry=db.query_row("SELECT coalesce(max(json_extract(body,'$.retryCount'))+1,0) FROM timeline WHERE partition=? AND json_extract(body,'$.uploadTaskId')=?",
        params![partition,job],|r|r.get(0)).unwrap_or(0);
    }
    LOCAL.with(|c| {
        c.replace(Some(Context {
            partition,
            trace: Uuid::new_v4().to_string(),
            job: Some(job.into()),
            resource: Some(resource.into()),
            retry,
        }))
    });
    Task
}
pub fn retry() {
    LOCAL.with(|c| {
        if let Some(ctx) = c.borrow_mut().as_mut() {
            ctx.retry += 1;
        }
    });
    event("Upload", "retry", "waiting", None, None, 0);
}
pub fn open(root: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(root.join("events.sqlite"))?;
    db.busy_timeout(std::time::Duration::from_millis(250))?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS timeline(ts INTEGER,partition TEXT,body TEXT);
 CREATE INDEX IF NOT EXISTS timeline_time ON timeline(ts);
 CREATE TABLE IF NOT EXISTS versions(partition TEXT PRIMARY KEY,version TEXT,ts INTEGER);
 DELETE FROM timeline WHERE ts<(unixepoch()-604800)*1000;
 DELETE FROM versions WHERE ts<unixepoch()-604800;",
    )?;
    Ok(db)
}
fn context() -> Context {
    LOCAL
        .with(|c| c.borrow().clone())
        .unwrap_or_else(|| Context {
            partition: ACTIVE
                .lock()
                .ok()
                .and_then(|x| x.as_ref().map(|a| a.1.clone()))
                .unwrap_or_else(|| "offline".into()),
            trace: Uuid::new_v4().to_string(),
            job: None,
            resource: None,
            retry: 0,
        })
}
pub fn event(
    module: &'static str,
    action: &'static str,
    status: &'static str,
    code: Option<&'static str>,
    http: Option<u16>,
    ms: u64,
) {
    if let Some(root) = ROOT.get() {
        let ctx = context();
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        let body = json!({"timestamp":ts,"eventId":Uuid::new_v4().to_string(),"traceId":ctx.trace,"module":module,"action":action,"status":status,"errorCode":code,"httpStatus":http,"retryCount":ctx.retry,"uploadTaskId":ctx.job,"relatedResourceId":ctx.resource,"durationMs":ms});
        if open(root)
            .and_then(|db| {
                db.execute(
                    "INSERT INTO timeline VALUES(?,?,?)",
                    params![ts, ctx.partition, body.to_string()],
                )
            })
            .is_err()
        {
            LOST.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(windows)]
pub fn http(
    url: &str,
    method: &str,
    start: Instant,
    result: &Result<crate::server::Reply, String>,
) {
    let Ok(url) = tauri::Url::parse(url) else {
        return;
    };
    let path = url.path();
    if path.ends_with("/diagnostics") {
        return;
    }
    let origin = url.origin().ascii_serialization();
    let local = LOCAL.with(|c| c.borrow().is_some());
    if !local
        && !ACTIVE.lock().ok().is_some_and(|v| {
            v.as_ref()
                .is_some_and(|a| a.0 == origin && a.1 == scope(&origin))
        })
    {
        return;
    }
    let status = result.as_ref().ok().and_then(|r| r.0.parse::<u16>().ok());
    let code = match result {
        Err(e) if e.contains("超时") => Some("TIMEOUT"),
        Err(_) => Some("NETWORK"),
        Ok(_) if status == Some(429) => Some("RATE_LIMIT"),
        Ok(_) if status == Some(503) => Some("UNAVAILABLE"),
        Ok(_) if !matches!(status, Some(200..=299)) => Some("HTTP"),
        _ => None,
    };
    let action = if path.ends_with("/capabilities") {
        "capabilities"
    } else if path.contains("/visitor/") {
        "view"
    } else if path.contains("/parts/") {
        "part"
    } else if path.ends_with("/complete") {
        "complete"
    } else if path.ends_with("/releases") && method == "POST" {
        "create"
    } else if path.contains("/uploads/") {
        "object"
    } else if path.contains("/releases/") {
        "release"
    } else if path.contains("/libraries/") {
        "binding"
    } else {
        "request"
    };
    if action == "capabilities" {
        if let Ok((_, body, _)) = result {
            if let Some(v) = serde_json::from_str::<Value>(body)
                .ok()
                .and_then(|x| x["serverVersion"].as_str().map(String::from))
                .filter(|s| {
                    s.len() <= 11
                        && s.split('.').count() == 3
                        && s.split('.').all(|d| {
                            !d.is_empty() && d.len() <= 3 && d.bytes().all(|b| b.is_ascii_digit())
                        })
                })
            {
                if let Some(db) = ROOT.get().and_then(|root| open(root).ok()) {
                    let _ = db.execute(
                        "INSERT OR REPLACE INTO versions VALUES(?,?,unixepoch())",
                        params![context().partition, v],
                    );
                }
            }
        }
    }
    event(
        if action == "view" {
            "Gallery"
        } else {
            "Server Interaction"
        },
        action,
        if code.is_some() { "error" } else { "ok" },
        code,
        status,
        start.elapsed().as_millis() as u64,
    );
}

// Reserve space for the nearest 4 events on both sides of each failure before filling by recency.
pub fn collect(root: &Path, partition: &str) -> Result<Value, String> {
    let db = open(root).map_err(|_| "事件库不可用")?;
    let mut stmt=db.prepare("SELECT body FROM timeline WHERE partition=? AND ts BETWEEN (unixepoch()-604800)*1000 AND unixepoch()*1000+999 ORDER BY ts DESC,rowid DESC").map_err(|_|"事件查询失败")?;
    let mut rows = stmt.query([partition]).map_err(|_| "读取失败")?;
    let mut ring: std::collections::VecDeque<(usize, String)> = std::collections::VecDeque::new();
    let mut priority = std::collections::BTreeMap::new();
    let mut recent = Vec::new();
    let mut stages = std::collections::BTreeMap::new();
    let mut older = 0;
    let mut count = 0;
    const LIMIT: usize = 120;
    while let Some(row) = rows.next().map_err(|_| "读取失败")? {
        let s: String = row.get(0).map_err(|_| "读取失败")?;
        let v: Value = serde_json::from_str(&s).map_err(|_| "事件损坏")?;
        if let (Some(module), Some(action)) = (v["module"].as_str(), v["action"].as_str()) {
            stages
                .entry((module.to_owned(), action.to_owned()))
                .or_insert_with(|| (count, s.clone()));
        }
        if recent.len() < LIMIT {
            recent.push(s.clone());
        }
        if s.contains("\"status\":\"error\"") {
            for (i, v) in &ring {
                priority.insert(*i, v.clone());
            }
            older = 5;
        }
        if older > 0 {
            priority.insert(count, s.clone());
            older -= 1;
        }
        if priority.len() >= LIMIT {
            break;
        }
        ring.push_back((count, s));
        if ring.len() > 4 {
            ring.pop_front();
        }
        count += 1;
    }
    for (i, v) in stages.into_values().chain(recent.into_iter().enumerate()) {
        if priority.len() >= LIMIT {
            break;
        }
        priority.entry(i).or_insert(v);
    }
    let mut aliases = std::collections::HashMap::new();
    let mut events = Vec::new();
    for (_, raw) in priority.into_iter().take(LIMIT).rev() {
        let mut v: Value = serde_json::from_str(&raw).map_err(|_| "事件损坏")?;
        for key in ["uploadTaskId", "relatedResourceId"] {
            if let Some(id) = v[key].as_str() {
                let alias = aliases
                    .entry(id.to_owned())
                    .or_insert_with(|| Uuid::new_v4().to_string());
                v[key] = json!(alias);
            }
        }
        events.push(v);
    }
    let version = db
        .query_row(
            "SELECT version FROM versions WHERE partition=?",
            [partition],
            |r| r.get::<_, String>(0),
        )
        .ok();
    Ok(
        json!({"schema":2,"system":{"os":std::env::consts::OS,"arch":std::env::consts::ARCH},"serverVersion":version,"partial":events.len()==LIMIT||LOST.load(Ordering::Relaxed),"events":events}),
    )
}
