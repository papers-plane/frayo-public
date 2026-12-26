use crate::{
    catalog::{Catalogs, Result},
    renditions::{self, Part, Source},
    server,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use uuid::Uuid;

const SINGLE_LIMIT: usize = 512 * 1024;
const PART_BYTES: usize = 5 * 1024 * 1024;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    title: String,
    description: String,
    template_id: String,
    cover_index: usize,
    gap: u8,
    columns: u8,
    focus: Vec<u8>,
    wide: Vec<bool>,
}

#[derive(Clone, Deserialize, Serialize)]
struct StorySlot {
    title: String,
    text: String,
    start: usize,
    end: usize,
    cover: Option<usize>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    creative: Option<Value>,
    #[serde(default)]
    page: Option<Page>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    story_chapters: Option<Vec<StorySlot>>,
    origin: String,
    account: Uuid,
    site: Uuid,
    gallery: Uuid,
    binding: Uuid,
    audience: String,
    #[serde(default)]
    captions: BTreeMap<String, String>,
    #[serde(default)]
    locations: Option<BTreeMap<String, (i64, String)>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    studio: bool,
    keys: Vec<String>,
    all: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    id: String,
    state: String,
    photos: i64,
    processed: i64,
    reused: i64,
    total_bytes: i64,
    uploaded_bytes: i64,
    failed: i64,
    message: String,
    release_id: Option<String>,
    first_item: Option<String>,
    item_ids: Vec<Uuid>,
    selection: Selection,
}

struct Active {
    library: String,
    job: String,
    paused: Arc<AtomicBool>,
}

pub struct Publisher {
    catalogs: Catalogs,
    active: Arc<Mutex<Option<Active>>>,
}

// A binding scopes identity to one site and library. Never publish the source digest.
fn photo_id(binding: Uuid, sha: &str) -> Uuid {
    use sha2::{Digest, Sha256};
    let digest = Sha256::new()
        .chain_update(b"frayo-photo-v1")
        .chain_update(binding.as_bytes())
        .chain_update(sha.to_ascii_lowercase())
        .finalize();
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 15) | 0x80;
    bytes[8] = (bytes[8] & 63) | 0x80;
    Uuid::from_bytes(bytes)
}

impl Publisher {
    pub fn new(catalogs: Catalogs) -> Self {
        Self {
            catalogs,
            active: Arc::default(),
        }
    }

    fn database(&self, library: &str) -> Result<(Connection, PathBuf)> {
        let catalog = crate::studio::catalog_id(&self.catalogs, library)?;
        self.catalogs.library(&catalog)?;
        let directory = if catalog == library {
            self.catalogs.data_path().join(library)
        } else {
            self.catalogs.data_path().join("shared-album-publishing").join(Uuid::parse_str(library)?.to_string())
        };
        let root = directory.join("publish-jpeg-v1");
        fs::create_dir_all(&root)?;
        if fs::canonicalize(&root)? != root {
            return Err("发布缓存目录异常".into());
        }
        let db = Connection::open(directory.join("publishing.sqlite"))?;
        db.busy_timeout(Duration::from_secs(3))?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS job(id TEXT PRIMARY KEY, selection TEXT NOT NULL,
            state TEXT NOT NULL, package TEXT, photos INTEGER DEFAULT 0, processed INTEGER DEFAULT 0,
            reused INTEGER DEFAULT 0, total_bytes INTEGER DEFAULT 0, uploaded_bytes INTEGER DEFAULT 0,
            failed INTEGER DEFAULT 0, message TEXT DEFAULT '', release_id TEXT) STRICT;
            CREATE TABLE IF NOT EXISTS copies(source TEXT PRIMARY KEY, parts TEXT NOT NULL) STRICT;")?;
        Ok((db, root))
    }

    fn start(&self, library: String, selection: Option<Selection>) -> Result<String> {
        let (db, _) = self.database(&library)?;
        let mut active = self.active.lock().map_err(|_| "发布任务状态不可用")?;
        if active.is_some() {
            return Err("已有运行中的发布任务".into());
        }
        let job = if let Some(input) = selection {
            if !input.all && input.keys.is_empty() {
                return Err("请选择要提交的草稿照片".into());
            }
            if input.keys.len() > 100 {
                return Err("单个发布版本最多 100 张".into());
            }
            if !matches!(input.audience.as_str(), "Friends" | "Public") {
                return Err("受众无效".into());
            }
            server::origin(&input.origin)?;
            let id = Uuid::new_v4().to_string();
            db.execute(
                "INSERT INTO job(id,selection,state) VALUES (?1,?2,'queued')",
                params![id, serde_json::to_string(&input)?],
            )?;
            id
        } else {
            db.query_row(
                "SELECT id FROM job WHERE state NOT IN ('pending_review','cancelled') ORDER BY rowid DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?
            .ok_or("没有可继续的发布任务")?
        };
        db.execute(
            "UPDATE job SET state='queued',failed=0,message='' WHERE id=?1",
            [&job],
        )?;
        let paused = Arc::new(AtomicBool::new(false));
        *active = Some(Active {
            library: library.clone(),
            job: job.clone(),
            paused: paused.clone(),
        });
        let runner = Self {
            catalogs: self.catalogs.clone(),
            active: self.active.clone(),
        };
        let id = job.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let meta=runner.database(&library).ok().and_then(|(db,_)|db.query_row("SELECT selection FROM job WHERE id=?",[&id],|r|r.get::<_,String>(0)).ok()).and_then(|s|serde_json::from_str::<Selection>(&s).ok());
            let _trace=meta.map(|s|crate::telemetry::task(&s.origin,&id,&s.gallery.to_string()));
            let started=std::time::Instant::now();
            crate::telemetry::event("Upload","start","ok",None,None,0);
            let result = runner.run(&library, &id, &paused);
            let (status,code)=if result.is_ok(){("ok",None)}else if paused.load(Ordering::Relaxed){("paused",None)}else{("error",Some("UPLOAD"))};
            crate::telemetry::event("Upload","submit",status,code,None,started.elapsed().as_millis() as u64);
            if let Ok((db, _)) = runner.database(&library) {
                if let Err(error) = result {
                    let suspend = paused.load(Ordering::Relaxed);
                    let _ = db.execute(
                        "UPDATE job SET state=?1,message=?2,failed=?3 WHERE id=?4",
                        params![
                            if suspend { "paused" } else { "failed" },
                            if suspend {
                                String::new()
                            } else {
                                error.to_string()
                            },
                            i64::from(!suspend),
                            id
                        ],
                    );
                }
            }
            if let Ok(mut slot) = runner.active.lock() {
                *slot = None;
            }
        });
        Ok(job)
    }

    fn run(&self, library: &str, job: &str, pause: &AtomicBool) -> Result<()> {
        for attempt in 0..=2 {
            checkpoint(pause)?;
            let Err(error) = self.run_once(library, job, pause) else {
                return Ok(());
            };
            let Some(limited) = error.downcast_ref::<WaitForServer>() else {
                return Err(error);
            };
            let delay = server::retry_delay(&limited.header, attempt, server::now_seconds());
            if attempt == 2 || delay.is_none() {
                return Err(
                    format!("{}，已停止自动重试，请稍后手动继续冻结版本", limited.reason).into(),
                );
            }
            let (db, _) = self.database(library)?;
            crate::telemetry::retry();
            for remaining in (1..=delay.unwrap()).rev() {
                checkpoint(pause)?;
                let message = format!(
                    "{} · {remaining} 秒后重试（{}/2）",
                    limited.reason,
                    attempt + 1
                );
                db.execute("UPDATE job SET message=? WHERE id=?", params![message, job])?;
                std::thread::sleep(Duration::from_secs(1));
            }
            db.execute("UPDATE job SET message='' WHERE id=?", [job])?;
        }
        unreachable!()
    }

    // Always re-read the frozen release and acknowledged parts before replaying a write.
    fn run_once(&self, library: &str, job: &str, pause: &AtomicBool) -> Result<()> {
        let (db, root) = self.database(library)?;
        let (raw, package, known_release): (String, Option<String>, Option<String>) = db
            .query_row(
                "SELECT selection,package,release_id FROM job WHERE id=?1",
                [job],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
        let target: Selection = serde_json::from_str(&raw)?;
        let origin = server::origin(&target.origin)?;
        let capabilities = upload_request(&origin, "GET", "capabilities", false, None)?;
        if target.creative.is_some() {
            require_creative(&origin,&capabilities)?;
        }
        if capabilities["upload"]["kind"] != "server-multipart-v1"
            || capabilities["upload"]["partBytes"] != PART_BYTES
        {
            return Err("服务器不支持同源分片上传，请升级服务端".into());
        }
        let suffix = format!(
            "sites/{}/galleries/{}/libraries/{library}",
            target.site, target.gallery
        );
        let live = upload_request(&origin, "GET", &format!("desktop/{suffix}"), true, None)?;
        let audience = target.audience.to_lowercase();
        if live["accountId"] != json!(target.account)
            || live["bindingId"] != json!(target.binding)
            || live["audience"] != audience
        {
            return Err("发布目标、绑定或受众已变化，请重新确认草稿".into());
        }
        db.execute("UPDATE job SET failed=0,message='' WHERE id=?1", [job])?;
        let package = match package {
            Some(package) => package,
            None => self.prepare(&db, &root, library, job, &target, &live, pause)?,
        };
        let manifest: Value = serde_json::from_str(&package)?;
        let route = format!(
            "sites/{}/galleries/{}/releases",
            target.site, target.gallery
        );
        let parts: Vec<Part> = serde_json::from_value(manifest["parts"].clone())?;
        let remote_limit = capabilities["maxPartBytes"].as_u64().ok_or("服务器未声明副本限制")?;
        if parts.iter().any(|p| p.bytes > renditions::MAX_OUTPUT || p.bytes as u64 > remote_limit) {
            return Err("展示副本超出服务器或客户端的单文件限制".into());
        }
        let signature = renditions::checksum(package.as_bytes());
        checkpoint(pause)?;
        let mut receipt: Value = if let Some(id) = known_release {
            let id = Uuid::parse_str(&id)?;
            upload_request(&origin, "GET", &format!("{route}/{id}"), true, None)?
        } else {
            let config = format!("header = \"Authorization: Bearer {}\"\nheader = \"Content-Type: application/json\"\nheader = \"X-Manifest-SHA256: {signature}\"\ndata-binary = \"{}\"\n",
                server::quote(&server::read_token(&origin)?), server::quote(&package));
            let (reply, exit_code) =
                server::call_curl_with_exit_code(&format!("{origin}/api/v1/{route}"), "POST", &config, 65);
            let (code, response) = frozen_release_response(reply, exit_code)?;
            if !matches!(code.as_str(), "200" | "201") {
                return Err(http_failure(&code, &response).into());
            }
            serde_json::from_str(&response)?
        };
        if receipt["manifestSha256"] != signature {
            return Err("服务器版本与本地冻结清单的摘要不一致".into());
        }
        let release = Uuid::parse_str(receipt["id"].as_str().ok_or("服务器缺少版本 ID")?)?;
        db.execute(
            "UPDATE job SET state='uploading',release_id=?1 WHERE id=?2",
            params![release.to_string(), job],
        )?;
        if !matches!(
            receipt["state"].as_str(),
            Some("uploading" | "pending_review")
        ) {
            return Err("服务器版本已关闭，请创建新发布任务".into());
        }
        let endpoint = format!("{route}/{release}");
        let mut uploaded = parts
            .iter()
            .filter(|part| !missing(&receipt, &part.sha256))
            .map(|p| p.bytes)
            .sum::<usize>();
        db.execute(
            "UPDATE job SET uploaded_bytes=?1 WHERE id=?2",
            params![uploaded as i64, job],
        )?;
        let previous: Option<(String,String)> = db.query_row(
            "SELECT release_id,package FROM job WHERE id<>? AND state='pending_review' AND release_id IS NOT NULL
             AND json_extract(selection,'$.origin')=? AND json_extract(selection,'$.binding')=?
             AND json_extract(selection,'$.gallery')=? AND json_extract(selection,'$.audience')=?
             ORDER BY rowid DESC LIMIT 1",
            params![job,target.origin,target.binding.to_string(),target.gallery.to_string(),target.audience],
            |r|Ok((r.get(0)?,r.get(1)?)),
        ).optional()?;
        let cached_parts = previous
            .as_ref()
            .map(|(_, prior)| -> Result<Vec<Part>> {
                let value: Value = serde_json::from_str(prior)?;
                Ok(serde_json::from_value(value["parts"].clone())?)
            })
            .transpose()?
            .unwrap_or_default();
        for part in parts {
            checkpoint(pause)?;
            if !missing(&receipt, &part.sha256) {
                continue;
            }
            let reused = if let Some((prior, _)) = previous
                .as_ref()
                .filter(|_| cached_parts.iter().any(|p| p.sha256 == part.sha256))
            {
                let path = format!("{endpoint}/uploads/{}/reuse", part.sha256);
                match upload_request(
                    &origin,
                    "POST",
                    &path,
                    true,
                    Some(json!({"releaseId":prior})),
                ) {
                    Ok(value) => Some(value),
                    Err(error) if error.to_string().contains("HTTP 404") => None,
                    Err(error) => return Err(error.into()),
                }
            } else {
                None
            };
            receipt = match reused {
                Some(value) => value,
                None => send_part(&origin, &endpoint, &root, &part, pause)?,
            };
            uploaded += part.bytes;
            db.execute(
                "UPDATE job SET uploaded_bytes=?1 WHERE id=?2",
                params![uploaded as i64, job],
            )?;
        }
        if receipt["state"] != "pending_review" {
            return Err("服务器未确认全部副本，任务可以重试".into());
        }
        db.execute("UPDATE job SET state='pending_review' WHERE id=?1", [job])?;
        Ok(())
    }

    fn prepare(
        &self,
        db: &Connection,
        root: &Path,
        library: &str,
        job: &str,
        target: &Selection,
        live: &Value,
        pause: &AtomicBool,
    ) -> Result<String> {
        let catalog_id = crate::studio::catalog_id(&self.catalogs, library)?;
        let catalog = self.catalogs.library(&catalog_id)?;
        let mut query = catalog.prepare(
            "WITH selected(root,identity,path,sha,gps,exif,position,draft_id) AS (
            SELECT r.path,r.identity,p.path,lower(hex(d.sha)),d.gps,d.exif,
              coalesce(c.position,0),d.id
            FROM drafts d LEFT JOIN curated c ON c.sha=d.sha
            JOIN analysis a ON a.sha256=d.sha JOIN photos p ON p.analysis_id=a.id
            JOIN roots r ON r.id=p.root_id
            WHERE NOT ?10 AND d.origin=?1 AND d.account=?2 AND d.site=?3 AND d.gallery=?4 AND d.binding=?5
            AND d.audience=?6 AND r.bound=1 AND p.state='valid'
            AND (?7 OR d.sha IN (SELECT unhex(value) FROM json_each(?8)))
            AND (?9 IS NULL OR EXISTS (
                SELECT 1 FROM json_each(?9) location WHERE location.key=lower(hex(d.sha))
                AND json_extract(location.value,'$[0]')=p.root_id AND json_extract(location.value,'$[1]')=p.path))
            GROUP BY d.id
            UNION ALL
            SELECT r.path,r.identity,p.path,lower(hex(a.sha256)),'strip','strip',0,0
            FROM json_each(?9) location
            JOIN photos p ON p.root_id=json_extract(location.value,'$[0]')
              AND p.path=json_extract(location.value,'$[1]')
            JOIN roots r ON r.id=p.root_id
            JOIN analysis a ON a.id=p.analysis_id AND lower(hex(a.sha256))=location.key
            WHERE ?10 AND r.bound=1 AND p.state='valid'
              AND location.key IN (SELECT value FROM json_each(?8))
            )
            SELECT root,identity,path,sha,gps,exif FROM selected
            ORDER BY position,draft_id LIMIT 101",
        )?;
        let mut sources = query
            .query_map(
                params![
                    target.origin,
                    target.account.to_string(),
                    target.site.to_string(),
                    target.gallery.to_string(),
                    target.binding.to_string(),
                    target.audience,
                    target.all,
                    serde_json::to_string(&target.keys)?,
                    target
                        .locations
                        .as_ref()
                        .map(serde_json::to_string)
                        .transpose()?,
                    target.studio
                ],
                |r| {
                    Ok((
                        Source {
                            root: r.get(0)?,
                            identity: r.get(1)?,
                            path: r.get(2)?,
                            sha: r.get(3)?,
                        },
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if !target.all {
            sources.sort_by_key(|(source, _, _)| {
                target
                    .keys
                    .iter()
                    .position(|key| key.eq_ignore_ascii_case(&source.sha))
            });
        }
        if sources.is_empty()
            || sources.len() > 100
            || (!target.all && sources.len() != target.keys.len())
        {
            return Err("需要 1–100 张使用相同发布目标且仍可读取的草稿照片".into());
        }
        if sources
            .iter()
            .any(|(_, gps, exif)| gps != "strip" || exif != "strip")
        {
            return Err("请明确确认本批发布副本移除 GPS 和 EXIF".into());
        }
        db.execute(
            "UPDATE job SET state='preparing',photos=?1,processed=0,reused=0 WHERE id=?2",
            params![sources.len() as i64, job],
        )?;
        let mut items = Vec::new();
        let mut parts = BTreeMap::new();
        let mut reused = 0;
        for (index, (source, _, _)) in sources.iter().enumerate() {
            checkpoint(pause)?;
            let cached: Option<String> = db
                .query_row(
                    "SELECT parts FROM copies WHERE source=?1",
                    [&source.sha],
                    |r| r.get(0),
                )
                .optional()?;
            let cached = cached.and_then(|value| serde_json::from_str(&value).ok());
            let (views, hit) = renditions::copies(root, source, cached)
                .map_err(|e| format!("第 {} 张照片：{e}", index + 1))?;
            if hit {
                reused += 1;
            }
            db.execute("INSERT INTO copies VALUES (?1,?2) ON CONFLICT(source) DO UPDATE SET parts=excluded.parts",
                params![source.sha,serde_json::to_string(&views)?])?;
            items.push(json!({"id":photo_id(target.binding, &source.sha),"libraryBindingId":target.binding,"caption":target.captions.get(&source.sha).map(String::as_str).unwrap_or(""),"tags":[],
                "renditions":{"thumbnail":views[0].sha256,"display":views[1].sha256,"full":views[2].sha256}}));
            for view in views {
                parts.insert(view.sha256.clone(), view);
            }
            db.execute(
                "UPDATE job SET processed=?1,reused=?2 WHERE id=?3",
                params![(index + 1) as i64, reused, job],
            )?;
        }
        let size = parts.values().map(|part| part.bytes).sum::<usize>();
        let mut manifest = json!({"schemaVersion":2,"clientReleaseId":job,"siteId":target.site,"galleryId":target.gallery,
            "expectedGalleryRevision":live["revision"],"audience":target.audience.to_lowercase(),
            "items":items,"parts":parts.into_values().collect::<Vec<_>>()});
        if let Some(site) = &target.creative {
            manifest["schemaVersion"] = json!(5);
            manifest["creative"] = project_site(site, target.binding, &target.keys)?;
        } else if let Some(page) = &target.page {
            let cover = manifest["items"]
                .get(page.cover_index)
                .ok_or("封面不属于发布照片")?["id"]
                .clone();
            manifest["schemaVersion"] = json!(4);
            manifest["page"] = json!({
                "title":page.title,"description":page.description,"templateId":page.template_id,
                "coverPhotoId":cover,"gap":page.gap,"columns":page.columns,
                "focus":page.focus,"wide":page.wide,"rendererVersion":1
            });
        }
        let raw = serde_json::to_string(&manifest)?;
        db.execute(
            "UPDATE job SET package=?1,total_bytes=?2 WHERE id=?3",
            params![raw, size as i64, job],
        )?;
        Ok(raw)
    }
}

fn checkpoint(pause: &AtomicBool) -> Result<()> {
    if pause.load(Ordering::Relaxed) {
        Err("发布任务已暂停".into())
    } else {
        Ok(())
    }
}

fn missing(receipt: &Value, digest: &str) -> bool {
    receipt["missingParts"]
        .as_array()
        .is_some_and(|parts| parts.iter().any(|part| part == digest))
}

fn http_failure(code: &str, body: &str) -> String {
    let decoded: Value = serde_json::from_str(body).unwrap_or_default();
    let detail = decoded["detail"].as_str().unwrap_or("");
    format!("服务器返回 HTTP {code} {detail}")
}

#[derive(Debug)]
struct WaitForServer {
    header: String,
    reason: &'static str,
}

impl std::fmt::Display for WaitForServer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.reason)
    }
}
impl std::error::Error for WaitForServer {}

fn transient_transport_failure(exit_code: Option<i32>) -> bool {
    matches!(exit_code, Some(6 | 7 | 18 | 28 | 52 | 55 | 56))
}

fn frozen_release_response(
    reply: std::result::Result<server::Reply, String>,
    exit_code: Option<i32>,
) -> Result<(String, String)> {
    // The server deduplicates this POST by clientReleaseId and requires the same frozen bytes.
    let (code, body, header) = match reply {
        Ok(reply) => reply,
        Err(_) if transient_transport_failure(exit_code) => {
            return Err(WaitForServer {
                header: String::new(),
                reason: "创建上传版本时连接中断",
            }
            .into());
        }
        Err(error) => return Err(format!("创建上传版本失败：{error}").into()),
    };
    if matches!(code.as_str(), "408" | "500" | "502" | "503" | "504") {
        return Err(WaitForServer {
            header,
            reason: "创建上传版本暂时失败",
        }
        .into());
    }
    check_limit((code, body, header))
}

fn part_upload_response(
    reply: std::result::Result<server::Reply, String>,
    exit_code: Option<i32>,
) -> Result<(String, String)> {
    let (code, body, header) = match reply {
        Ok(reply) => reply,
        Err(_) if transient_transport_failure(exit_code) => {
            return Err(WaitForServer {
                header: String::new(),
                reason: "上传连接中断",
            }
            .into());
        }
        Err(error) => return Err(error.into()),
    };
    if matches!(code.as_str(), "408" | "500" | "502" | "503" | "504") {
        return Err(WaitForServer {
            header,
            reason: "上传暂时失败",
        }
        .into());
    }
    check_limit((code, body, header))
}

#[test]
fn retry_only_transient_part_upload_failures() {
    for exit_code in [28, 52, 56] {
        let error = part_upload_response(Err("transport failure".into()), Some(exit_code)).unwrap_err();
        assert!(error.downcast_ref::<WaitForServer>().is_some());
    }
    let error = part_upload_response(Err("certificate failure".into()), Some(60)).unwrap_err();
    assert!(error.downcast_ref::<WaitForServer>().is_none());
    for code in ["401", "403", "409"] {
        let reply = (code.into(), String::new(), String::new());
        assert_eq!(part_upload_response(Ok(reply), Some(0)).unwrap().0, code);
    }
}

#[test]
fn retry_only_transient_frozen_release_failures() {
    for exit_code in [28, 52, 56] {
        let err = frozen_release_response(Err("transport failure".into()), Some(exit_code)).unwrap_err();
        assert!(err.downcast_ref::<WaitForServer>().is_some());
    }
    let err = frozen_release_response(Err("certificate failure".into()), Some(60)).unwrap_err();
    assert!(err.downcast_ref::<WaitForServer>().is_none());
    let err = frozen_release_response(Ok(("503".into(), String::new(), "11".into())), Some(0)).unwrap_err();
    assert_eq!(err.downcast_ref::<WaitForServer>().unwrap().header, "11");
    let (code, _) = frozen_release_response(Ok(("409".into(), String::new(), String::new())), Some(0)).unwrap();
    assert_eq!(code, "409");
}

#[test]
fn interrupted_frozen_manifest_can_replay_identical_request() -> Result<()> {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0")?;
    let endpoint = format!("http://{}/releases", listener.local_addr()?);
    let manifest = r#"{"clientReleaseId":"00000000-0000-4000-8000-000000000001"}"#;
    let checksum = renditions::checksum(manifest.as_bytes());
    let config = format!(
        "header = \"Content-Type: application/json\"\nheader = \"X-Manifest-SHA256: {checksum}\"\ndata-binary = \"{}\"\n",
        server::quote(manifest)
    );
    let fixture_checksum = checksum.clone();
    let fixture = std::thread::spawn(move || {
        for attempt in 0..2 {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut input = BufReader::new(&mut stream);
            let mut request = String::new();
            input.read_line(&mut request).unwrap();
            assert!(request.starts_with("POST /releases "));
            let mut bytes = None;
            let mut digest = None;
            loop {
                let mut header = String::new();
                input.read_line(&mut header).unwrap();
                if header.trim().is_empty() {
                    break;
                }
                if let Some((key, value)) = header.split_once(':') {
                    if key.eq_ignore_ascii_case("Content-Length") {
                        bytes = Some(value.trim().parse::<usize>().unwrap());
                    } else if key.eq_ignore_ascii_case("X-Manifest-SHA256") {
                        digest = Some(value.trim().to_owned());
                    }
                }
            }
            let mut body = vec![0; bytes.unwrap()];
            input.read_exact(&mut body).unwrap();
            assert_eq!(body, manifest.as_bytes());
            assert_eq!(digest.as_deref(), Some(fixture_checksum.as_str()));
            if attempt == 1 {
                // The first request was received before its response was lost.
                stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
            }
        }
    });
    let (reply, code) = server::call_curl_with_exit_code(&endpoint, "POST", &config, 5);
    assert!(reply.is_err());
    assert!(frozen_release_response(reply, code).unwrap_err().downcast_ref::<WaitForServer>().is_some());
    let (reply, code) = server::call_curl_with_exit_code(&endpoint, "POST", &config, 5);
    assert_eq!(frozen_release_response(reply, code)?.0, "200");
    fixture.join().unwrap();
    Ok(())
}

fn check_limit((code, body, header): server::Reply) -> Result<(String, String)> {
    if code == "429" {
        if body.contains("当日上传额度不足") {
            return Err("当日上传额度不足，请次日手动继续".into());
        }
        return Err(WaitForServer {
            header,
            reason: "服务器限流 HTTP 429",
        }
        .into());
    }
    Ok((code, body))
}

fn upload_request(
    origin: &str,
    method: &str,
    path: &str,
    auth: bool,
    data: Option<Value>,
) -> Result<Value> {
    let (code, body) = check_limit(server::request_raw(origin, method, path, auth, data)?)?;
    Ok(server::decode(&code, &body)?)
}

fn put(url: &str, origin: &str, root: &Path, bytes: &[u8], digest: Option<&str>) -> Result<Value> {
    let path = root.join(format!("{}.part", Uuid::new_v4()));
    fs::write(&path, bytes)?;
    let result = (|| -> Result<Value> {
        let mut config = format!(
            "upload-file = \"{}\"\n",
            server::quote(&path.to_string_lossy())
        );
        config.push_str(&format!(
            "header = \"Authorization: Bearer {}\"\n",
            server::quote(&server::read_token(origin)?)
        ));
        if let Some(checksum) = digest {
            config.push_str(&format!("header = \"Content-Type: application/octet-stream\"\nheader = \"X-Part-SHA256: {checksum}\"\n"));
        } else {
            config.push_str("header = \"Content-Type: image/jpeg\"\n");
        }
        let timeout = if digest.is_some() { 600 } else { 120 };
        let (reply, exit_code) = server::call_curl_with_exit_code(url, "PUT", &config, timeout);
        let (code, body) = part_upload_response(reply, exit_code)?;
        if !matches!(code.as_str(), "200" | "201") {
            return Err(http_failure(&code, &body).into());
        }
        let reply: Value = serde_json::from_str(&body)?;
        if digest.is_some_and(|expected| reply["sha256"] != expected) {
            return Err("分片回执摘要不匹配".into());
        }
        Ok(reply)
    })();
    let _ = fs::remove_file(path);
    result
}

fn send_part(
    origin: &str,
    release: &str,
    root: &Path,
    part: &Part,
    pause: &AtomicBool,
) -> Result<Value> {
    let data = renditions::blob(root, &part.sha256)?;
    let path = format!("{release}/uploads/{}", part.sha256);
    if data.len() <= SINGLE_LIMIT {
        return put(
            &format!("{origin}/api/v1/{path}/object"),
            origin,
            root,
            &data,
            None,
        );
    }
    upload_request(origin, "POST", &path, true, None)?;
    let progress = upload_request(origin, "GET", &path, true, None)?;
    if progress["partBytes"] != PART_BYTES {
        return Err("服务器分片尺寸不兼容".into());
    }
    for (index, chunk) in data.chunks(PART_BYTES).enumerate() {
        checkpoint(pause)?;
        let number = index + 1;
        if progress["received"]
            .as_array()
            .is_some_and(|parts| parts.iter().any(|p| p == number))
        {
            continue;
        }
        let receipt = put(
            &format!("{origin}/api/v1/{path}/parts/{number}"),
            origin,
            root,
            chunk,
            Some(&renditions::checksum(chunk)),
        )?;
        if receipt["number"] != number {
            return Err("分片回执序号不匹配".into());
        }
    }
    checkpoint(pause)?;
    upload_request(origin, "POST", &format!("{path}/complete"), true, None)
}

#[tauri::command]
pub async fn publish_start(
    library: String,
    mut selection: Option<Selection>,
    studio_revision: Option<String>,
    state: tauri::State<'_, Publisher>,
) -> std::result::Result<String, String> {
    if let Some(input) = selection.as_mut() {
        input.studio = studio_revision.is_some();
        if let Some(creative)=&input.creative {
            if !input.studio || input.page.is_some() || input.story_chapters.is_some() || server::origin(&input.origin).is_err() {
                return Err("请绑定有效的 HTTPS 服务或本机审核目标".into())
            }
            project_site(creative,input.binding,&input.keys).map_err(|e|e.to_string())?;
        }
        if let Some(revision) = studio_revision {
            if input.all || (input.page.is_none() && input.creative.is_none()) || input.locations.is_none() {
                return Err("Studio 发布需要明确的照片顺序与来源".into());
            }
            let catalog_id = crate::studio::catalog_id(&state.catalogs, &library).map_err(|e| e.to_string())?;
            let catalog = state.catalogs.library(&catalog_id).map_err(|e| e.to_string())?;
            crate::workflow::check_revision(&catalog, &catalog_id, &revision)
                .map_err(|e| e.to_string())?;
        }
    }
    state.start(library, selection).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn publish_pause(
    library: String,
    state: tauri::State<'_, Publisher>,
) -> std::result::Result<(), String> {
    let active = state.active.lock().map_err(|_| "发布任务状态不可用")?;
    if let Some(job) = active.as_ref().filter(|job| job.library == library) {
        job.paused.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub fn publish_cancel(
    library: String,
    job: String,
    state: tauri::State<'_, Publisher>,
) -> std::result::Result<(), String> {
    (|| -> Result<()> {
        let active = state.active.lock().map_err(|_| "发布任务状态不可用")?;
        if active.is_some() {
            return Err("请先暂停上传并等待当前分片完成".into());
        }
        let (db, _) = state.database(&library)?;
        let (raw, id, frozen): (String, Option<String>, bool) = db.query_row(
            "SELECT selection,release_id,package IS NOT NULL FROM job WHERE id=? AND state NOT IN ('pending_review','cancelled')",
            [&job], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        if frozen {
            let target: Selection = serde_json::from_str(&raw)?;
            let origin = server::origin(&target.origin)?;
            let release = match id {
                Some(id) => Uuid::parse_str(&id)?.to_string(),
                None => format!("client/{}", Uuid::parse_str(&job)?),
            };
            let path = format!("sites/{}/galleries/{}/releases/{release}/cancel", target.site, target.gallery);
            let reply = server::request(&origin, "POST", &path, true, None)?;
            if reply["state"] != "expired" {
                return Err("服务器未确认取消".into());
            }
        }
        db.execute("UPDATE job SET state='cancelled',message='',failed=0 WHERE id=?", [&job])?;
        Ok(())
    })().map_err(|e|e.to_string())
}

#[tauri::command]
pub fn publish_status(
    library: String,
    state: tauri::State<'_, Publisher>,
) -> std::result::Result<Option<Status>, String> {
    (|| -> Result<_> {
        let (db,_)=state.database(&library)?;
        let mut result=db.query_row("SELECT id,state,photos,processed,reused,total_bytes,uploaded_bytes,failed,message,release_id,json_extract(package,'$.items[0].id'),selection,
            CASE WHEN state='pending_review' AND json_type(selection,'$.storyChapters')='array'
            THEN (SELECT json_group_array(json_extract(value,'$.id') ORDER BY key) FROM json_each(job.package,'$.items')) END
            FROM job ORDER BY rowid DESC LIMIT 1",[],|r| Ok(Status {id:r.get(0)?,state:r.get(1)?,photos:r.get(2)?,
            processed:r.get(3)?,reused:r.get(4)?,total_bytes:r.get(5)?,uploaded_bytes:r.get(6)?,failed:r.get(7)?,
            message:r.get(8)?,release_id:r.get(9)?,first_item:r.get(10)?,selection:serde_json::from_str(&r.get::<_,String>(11)?).map_err(|_|rusqlite::Error::InvalidQuery)?,
            item_ids:r.get::<_,Option<String>>(12)?.map(|value| serde_json::from_str(&value)).transpose().map_err(|_|rusqlite::Error::InvalidQuery)?.unwrap_or_default()})).optional()?;
        let active=state.active.lock().map_err(|_|"发布任务状态不可用")?;
        if let Some(status)=result.as_mut() {
            if matches!(status.state.as_str(),"queued"|"preparing"|"uploading")
                && !active.as_ref().is_some_and(|job|job.library==library && job.job==status.id) {
                status.state="paused".into();
            }
        }
        Ok(result)
    })().map_err(|e|e.to_string())
}

#[test]
fn stable_photo_id_is_scoped_and_case_independent() {
    let binding = Uuid::new_v4();
    let id = photo_id(binding, "ab");
    assert_eq!(id, photo_id(binding, "AB"));
    assert_ne!(id, photo_id(binding, "cd"));
    assert_ne!(id, photo_id(Uuid::new_v4(), "ab"));
}

#[test]
#[ignore = "launched by the isolated HTTPS fixture with a synthetic device"]
fn local_https_resume() -> Result<()> {
    let test: Value = serde_json::from_reader(std::io::stdin())?;
    let origin = server::origin(test["origin"].as_str().unwrap())?;
    assert!(origin.starts_with("https://127.0.0.1:"));
    let root = fs::canonicalize(test["root"].as_str().unwrap())?;
    let catalogs = Catalogs::new(root.join("catalogs"))?;
    if test["phase"] == "init" {
        let id = catalogs.create("QA")?;
        fs::write(root.join("library"), id)?;
        return Ok(());
    }
    let library = fs::read_to_string(root.join("library"))?;
    let publisher = Publisher::new(catalogs);
    let (db, cache) = publisher.database(&library)?;
    if test["phase"] == "freeze" {
        let raw = test["package"].as_str().unwrap();
        let manifest: Value = serde_json::from_str(raw)?;
        let selection = json!({"origin":origin, "account":test["account"],
            "site":manifest["siteId"], "gallery":manifest["galleryId"],
            "binding":manifest["items"][0]["libraryBindingId"], "audience":"Public",
            "keys":[], "all":true});
        let parts: Vec<Part> = serde_json::from_value(manifest["parts"].clone())?;
        for part in &parts {
            let data = renditions::blob(&root, &part.sha256)?;
            fs::write(cache.join(format!("{}.jpg", part.sha256)), data)?;
        }
        db.execute(
            "INSERT INTO job(id,selection,state,package,release_id,total_bytes)
            VALUES (?,?,'uploading',?,?,?)",
            params![
                manifest["clientReleaseId"].as_str(),
                selection.to_string(),
                raw,
                test["release"].as_str(),
                parts.iter().map(|p| p.bytes).sum::<usize>() as i64
            ],
        )?;
        return Ok(());
    }
    let job: String = db.query_row("SELECT id FROM job WHERE state='uploading'", [], |r| {
        r.get(0)
    })?;
    publisher.run(&library, &job, &AtomicBool::new(false))?;
    assert!(db.query_row(
        "SELECT state='pending_review' AND uploaded_bytes=total_bytes FROM job WHERE id=?",
        [job],
        |r| r.get::<_, bool>(0)
    )?);
    Ok(())
}

// Creative v5 is opt-in, bound to the same verified sources and consent as Studio.
fn require_creative(origin:&str, caps:&Value)->Result<()> {
    if server::origin(origin).is_err() || caps["creativeSiteVersion"]!=1 || caps["desktopUpload"]!=2
        || !caps["manifestVersions"].as_array().is_some_and(|v|v.contains(&json!(5))) {
        return Err("此目标不支持新版网站审核，未上传。".into());
    }
    Ok(())
}

fn project_site(site:&Value, binding:Uuid, keys:&[String])->Result<Value> {
    let bad="网站媒体与本次精选不匹配，请检查发布范围";
    if keys.is_empty() || site["version"]!=1 || site.to_string().len()>1024*1024 {return Err(bad.into())}
    let mut out=site.clone();
    let mut ids=BTreeMap::new();
    for k in keys {
        if k.len()!=64 || !k.bytes().all(|b|b.is_ascii_hexdigit()) {return Err(bad.into())}
        ids.insert(format!("photo-{k}"),json!(photo_id(binding,k)));
    }
    let convert=|v:&mut Value| -> Result<()> {
        *v=ids.get(v.as_str().ok_or(bad)?).ok_or(bad)?.clone();
        Ok(())
    };
    let media=out["media"].as_array_mut().ok_or(bad)?;
    if media.len()!=keys.len() || ids.len()!=keys.len(){return Err(bad.into())}
    let mut unique=std::collections::BTreeSet::new();
    for m in media {
        if m.as_object().ok_or(bad)?.keys().any(|key|key!="id"&&key!="alt") || !unique.insert(m["id"].to_string()){return Err(bad.into())}
        convert(&mut m["id"])?;
    }
    for key in ["cover","logo"] {if let Some(id)=out.get_mut(key){convert(id)?}}
    for page in out["pages"].as_array_mut().ok_or(bad)? {
        if page["draft"]==true || (page["mode"]=="Blog" && page["published"]!=true){return Err(bad.into())}
        if let Some(id)=page.get_mut("cover"){convert(id)?}
        for b in page["blocks"].as_array_mut().ok_or(bad)? {
            if let Some(shots)=b.get_mut("shots") {
                for shot in shots.as_array_mut().ok_or(bad)? {convert(&mut shot["id"])?}
            }
        }
    }
    Ok(out)
}

#[test]
fn website_scope_and_capability(){
    let k="a".repeat(64);let id=format!("photo-{k}");let binding=Uuid::new_v4();
    let mut site=json!({"version":1,"logo":id,"media":[{"id":id,"alt":"QA"}],"pages":[{"cover":id,"blocks":[{"shots":[{"id":id}]}]}]});
    let mapped=project_site(&site,binding,&[k.clone()]).unwrap();
    assert_eq!(mapped["pages"][0]["blocks"][0]["shots"][0]["id"],json!(photo_id(binding,&k)));
    assert_eq!(mapped["logo"],mapped["media"][0]["id"]);
    site["media"][0]["src"]=json!("file:///ignored");
    assert!(project_site(&site,binding,&[k]).is_err());
    let caps=json!({"manifestVersions":[4,5],"creativeSiteVersion":1,"desktopUpload":2});
    assert!(require_creative("http://127.0.0.1:9876",&caps).is_ok());
    assert!(require_creative("https://example.org",&caps).is_ok());
    assert!(require_creative("http://example.org",&caps).is_err());
    assert!(require_creative("http://localhost",&json!({"manifestVersions":[4]})).is_err());
}

