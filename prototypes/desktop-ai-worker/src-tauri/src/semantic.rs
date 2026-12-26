#[path = "classification.rs"]
pub mod classification;
use crate::{
    ai_worker::Supervisor,
    catalog::{Catalogs, Result},
    scan,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use image::{imageops::FilterType, metadata::Orientation, DynamicImage, ImageDecoder, ImageReader};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{Cursor, Read},
    path::{Component, Path},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

pub const SPACE: &str =
    "google/siglip-base-patch16-224@7fd15f0689c79d79e38b1c2e2e2370a7bf2761ed/rgb224-bicubic-v1";
const DIM: usize = 768;

fn pixels(
    dir: &Path,
    identity: &str,
    relative: &str,
    sha: &[u8],
    orientation: Option<u8>,
    timings: &mut SourceTimings,
) -> Result<String> {
    let start = Instant::now();
    timings.attempted += 1;
    let rel = Path::new(relative);
    if rel.components().any(|c| !matches!(c, Component::Normal(_)))
        || scan::root_identity(dir)? != (dir.to_path_buf(), identity.to_owned())
    {
        return Err("source_unavailable".into());
    }
    let file = scan::open_verified(dir, &dir.join(rel))?;
    timings.open_us += microseconds(start);
    let start = Instant::now();
    let mut bytes = Vec::new();
    file.take(96 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
    timings.read_us += microseconds(start);
    timings.read_bytes += bytes.len() as u64;
    if bytes.len() > 96 * 1024 * 1024 {
        timings.byte_limit_rejections += 1;
        return Err("source_changed".into());
    }
    let start = Instant::now();
    let matches = &Sha256::digest(&bytes)[..] == sha;
    timings.hash_us += microseconds(start);
    if !matches {
        timings.hash_mismatches += 1;
        return Err("source_changed".into());
    }
    let start = Instant::now();
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    if !matches!(
        reader.format(),
        Some(image::ImageFormat::Jpeg | image::ImageFormat::Png | image::ImageFormat::WebP)
    ) {
        timings.unsupported_formats += 1;
        return Err("unsupported_image".into());
    }
    timings.probe_us += microseconds(start);
    let start = Instant::now();
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(256 << 20);
    reader.limits(limits);
    let decoder = reader.into_decoder()?;
    if decoder.total_bytes() > 256 << 20 {
        timings.decode_budget_rejections += 1;
        return Err("decode_budget".into());
    }
    let mut image = DynamicImage::from_decoder(decoder)?;
    timings.decode_us += microseconds(start);
    let start = Instant::now();
    if let Some(o) = orientation.and_then(Orientation::from_exif) {
        image.apply_orientation(o);
    }
    timings.orient_us += microseconds(start);
    let start = Instant::now();
    let resized = image.resize_exact(224, 224, FilterType::CatmullRom);
    timings.resize_us += microseconds(start);
    let start = Instant::now();
    let encoded = B64.encode(resized.to_rgb8().as_raw());
    timings.rgb_and_encode_us += microseconds(start);
    Ok(encoded)
}

fn rpc(worker: &Supervisor, request: Value) -> Result<Value> {
    let value = worker.semantic(request)?;
    if value["space"] != SPACE {
        return Err("unexpected_embedding_space".into());
    }
    Ok(value)
}
fn vector(bytes: &[u8]) -> Result<Vec<f32>> {
    if bytes.len() != DIM * 4 {
        return Err("invalid_embedding".into());
    }
    let v: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
        .collect();
    let norm: f32 = v.iter().map(|x| x * x).sum();
    if !norm.is_finite() || (norm - 1.).abs() > 0.003 {
        return Err("invalid_embedding".into());
    }
    Ok(v)
}
pub(crate) fn vectors(value: &Value, count: usize) -> Result<Vec<Vec<u8>>> {
    let rows = value["vectors"]
        .as_array()
        .filter(|r| r.len() == count)
        .ok_or("invalid_embedding")?;
    rows.iter()
        .map(|r| {
            let bytes = B64.decode(r.as_str().ok_or("invalid_embedding")?)?;
            vector(&bytes)?;
            Ok(bytes)
        })
        .collect()
}
fn counts(db: &Connection) -> Result<(i64, i64, i64)> {
    Ok(db.query_row("SELECT count(*),count(v.sha),count(f.sha) FROM (SELECT DISTINCT sha FROM semantic_assets) a
        LEFT JOIN semantic_vectors v ON v.space=?1 AND v.sha=a.sha LEFT JOIN semantic_failures f ON f.space=?1 AND f.sha=a.sha",[SPACE],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?)
}

fn scoped_counts(db: &Connection, scope: &str) -> Result<(i64, i64, i64)> {
    Ok(db.query_row(
        "WITH requested AS (SELECT DISTINCT unhex(value ->> 2) AS sha FROM json_each(?2))
         SELECT count(*), count(v.sha), count(f.sha) FROM requested a
         LEFT JOIN semantic_vectors v ON v.space=?1 AND v.sha=a.sha
         LEFT JOIN semantic_failures f ON f.space=?1 AND f.sha=a.sha
         WHERE EXISTS(SELECT 1 FROM semantic_assets live WHERE live.sha=a.sha)",
        params![SPACE, scope],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?)
}

#[derive(Default)]
pub struct Jobs {
    state: Mutex<HashMap<String, String>>,
    active: Mutex<Option<String>>,
    metrics: Mutex<HashMap<String, IndexMetrics>>,
}

type Scope = Vec<(i64, String, String)>;
type IndexPlan = (usize, bool, Option<Scope>);

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct IndexMetrics {
    model_load_ms: u64,
    source_decode_ms: u64,
    inference_rpc_ms: u64,
    sqlite_write_ms: u64,
    total_ms: u64,
    committed_images: usize,
    vector_write_us: u64,
    sqlite_commit_us: u64,
    sqlite_checkpoints: u64,
    reused_vectors: i64,
    source: SourceTimings,
    worker: HashMap<String, u64>,
}

const CHECKPOINT_BATCHES: usize = 4;
const CHECKPOINT_AGE: Duration = Duration::from_secs(8);

#[derive(Default)]
struct IndexCheckpoint {
    tones: Vec<(Vec<u8>, String)>,
    vectors: Vec<(Vec<u8>, Vec<u8>)>,
    failures: Vec<Vec<u8>>,
    batches: usize,
    started: Option<Instant>,
}

impl IndexCheckpoint {
    fn stage(&mut self, hashes: Vec<Vec<u8>>, vectors: Vec<Vec<u8>>, failures: Vec<Vec<u8>>) {
        self.started.get_or_insert_with(Instant::now);
        self.batches += 1;
        self.vectors.extend(hashes.into_iter().zip(vectors));
        self.failures.extend(failures);
    }

    fn due(&self) -> bool {
        self.batches >= CHECKPOINT_BATCHES
            || self.started.is_some_and(|start| start.elapsed() >= CHECKPOINT_AGE)
    }

    fn commit(&mut self, db: &mut Connection, metrics: &mut IndexMetrics) -> Result<()> {
        if self.batches == 0 {
            return Ok(());
        }
        let phase = Instant::now();
        let tx = db.transaction()?;
        let vector_write = Instant::now();
        let mut inserted = 0;
        {
            let mut insert = tx.prepare(
                "INSERT OR IGNORE INTO semantic_vectors(space,sha,dimension,vector)
                 SELECT ?1,?2,?3,?4 WHERE EXISTS(SELECT 1 FROM semantic_assets WHERE sha=?2)",
            )?;
            for (sha, bytes) in &self.vectors {
                inserted += insert.execute(params![SPACE, sha, DIM as i64, bytes])?;
            }
        }
        if !self.tones.is_empty() {
            tx.execute_batch(classification::SCHEMA)?;
            let mut save = tx.prepare("INSERT OR REPLACE INTO ai_tone_v1 SELECT ?1,?2 WHERE EXISTS(SELECT 1 FROM semantic_vectors WHERE sha=?1 AND space=?3)")?;
            for (sha, tone) in &self.tones {
                save.execute(params![sha, tone, SPACE])?;
            }
        }
        metrics.vector_write_us += microseconds(vector_write);
        {
            let mut insert = tx.prepare(
                "INSERT OR IGNORE INTO semantic_failures VALUES(?1,?2,'source_unreadable_or_changed')",
            )?;
            for sha in &self.failures {
                insert.execute(params![SPACE, sha])?;
            }
        }
        let commit = Instant::now();
        tx.commit()?;
        metrics.sqlite_commit_us += microseconds(commit);
        metrics.sqlite_write_ms += milliseconds(phase);
        metrics.sqlite_checkpoints += 1;
        metrics.committed_images += inserted;
        self.tones.clear();
        self.vectors.clear();
        self.failures.clear();
        self.batches = 0;
        self.started = None;
        Ok(())
    }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceTimings {
    attempted: u64,
    open_us: u64,
    read_us: u64,
    read_bytes: u64,
    hash_us: u64,
    probe_us: u64,
    decode_us: u64,
    orient_us: u64,
    resize_us: u64,
    rgb_and_encode_us: u64,
    byte_limit_rejections: u64,
    hash_mismatches: u64,
    unsupported_formats: u64,
    decode_budget_rejections: u64,
}

fn microseconds(start: Instant) -> u64 {
    start.elapsed().as_micros() as u64
}

fn milliseconds(start: Instant) -> u64 {
    start.elapsed().as_millis() as u64
}

impl Jobs {
    pub fn busy(&self) -> bool {
        self.active.lock().unwrap().is_some()
    }
    pub fn status(&self, db: &Connection, id: &str) -> Result<Value> {
        let (total, ready, failed) = counts(db)?;
        let plan = db.query_row("SELECT scope FROM semantic_resume", [], |r| r.get::<_, Option<String>>(0)).optional()?;
        let task = match &plan {
            Some(Some(scope)) => Some(scoped_counts(db, scope)?),
            Some(None) => Some((total, ready, failed)),
            None => None,
        }.map(|(total, processed, failed)| json!({
            "total": total, "processed": processed, "failed": failed,
            "pending": total.saturating_sub(processed + failed),
        }));
        let active = self.active.lock().unwrap();
        let state = self.state.lock().unwrap();
        let resumable = plan.is_some();
        Ok(
            json!({"total":total,"processed":ready,"failed":failed,"pending":total.saturating_sub(ready+failed),
            "state":state.get(id).map(String::as_str).unwrap_or(if resumable { "paused" } else { "idle" }),
            "workerBusy":active.is_some(),"resumable":resumable && active.as_deref()!=Some(id),"space":SPACE,
            "task":task,"timings":self.metrics.lock().unwrap().get(id)}),
        )
    }

    pub fn resume(self: &Arc<Self>, catalogs: Catalogs, id: String, worker: Arc<Supervisor>) -> Result<()> {
        self.launch(catalogs, id, worker, None)
    }

    pub fn cancel(&self, db: &Connection, id: &str) -> Result<()> {
        let active = self.active.lock().unwrap();
        if active.as_deref() == Some(id) {
            self.interrupt(id, false)?;
        }
        db.execute("DELETE FROM semantic_resume", [])?;
        if active.as_deref() != Some(id) {
            self.state.lock().unwrap().insert(id.into(), "cancelled".into());
        }
        Ok(())
    }
    pub fn interrupt(&self, id: &str, pause: bool) -> Result<()> {
        let mut s = self.state.lock().unwrap();
        if !s.get(id).is_some_and(|x| x == "running") {
            return Err("no_active_index_task".into());
        }
        s.insert(
            id.into(),
            if pause { "pausing" } else { "cancelling" }.into(),
        );
        Ok(())
    }
    pub fn start(
        self: &Arc<Self>,
        catalogs: Catalogs,
        id: String,
        worker: Arc<Supervisor>,
        batch: usize,
        retry: bool,
    ) -> Result<()> {
        self.start_scoped(catalogs, id, worker, batch, retry, None)
    }
    pub fn start_scoped(
        self: &Arc<Self>,
        catalogs: Catalogs,
        id: String,
        worker: Arc<Supervisor>,
        batch: usize,
        retry: bool,
        scope: Option<Scope>,
    ) -> Result<()> {
        self.launch(catalogs, id, worker, Some((batch, retry, scope)))
    }

    fn launch(self: &Arc<Self>, catalogs: Catalogs, id: String, worker: Arc<Supervisor>,
              plan: Option<IndexPlan>) -> Result<()> {
        let mut active = self.active.lock().unwrap();
        if active.is_some() {
            return Err("index_busy".into());
        }
        let db = catalogs.library(&id)?;
        let (batch, retry, scope) = if let Some((batch, retry, scope)) = plan {
            if !(1..=8).contains(&batch) {
                return Err("invalid_batch".into());
            }
            let saved = scope.as_ref().map(serde_json::to_string).transpose()?;
            db.execute("INSERT INTO semantic_resume VALUES(1,?1,?2,?3)
                ON CONFLICT(singleton) DO UPDATE SET batch=excluded.batch,retry=excluded.retry,scope=excluded.scope",
                params![batch as u16, retry, saved])?;
            (batch, retry, scope)
        } else {
            let (batch, retry, saved) = db.query_row("SELECT batch,retry,scope FROM semantic_resume", [], |row| {
                Ok((row.get::<_, u16>(0)?, row.get::<_, bool>(1)?, row.get::<_, Option<String>>(2)?))
            }).optional()?.ok_or("no_pending_index_task")?;
            (usize::from(batch), retry, saved.as_deref().map(serde_json::from_str).transpose()?)
        };
        *active = Some(id.clone());
        self.metrics.lock().unwrap().remove(&id);
        self.state
            .lock()
            .unwrap()
            .insert(id.clone(), "running".into());
        let jobs = self.clone();
        std::thread::spawn(move || {
            let started = Instant::now();
            let mut metrics = IndexMetrics::default();
            let result = jobs.run(&catalogs, &id, &worker, batch, retry, scope, &mut metrics);
            metrics.total_ms = milliseconds(started);
            let mut active = jobs.active.lock().unwrap();
            let mut states = jobs.state.lock().unwrap();
            let finished = result.is_ok() && states.get(&id).is_some_and(|s| s == "running") ||
                states.get(&id).is_some_and(|s| s == "cancelling");
            let mut status = match states.get(&id).map(String::as_str) {
                Some("pausing") if result.is_ok() => "paused".into(),
                Some("cancelling") if result.is_ok() => "cancelled".into(),
                _ => result.unwrap_or_else(|e| {
                    let s = e.to_string();
                    if s.len() < 48 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') {
                        s
                    } else {
                        "index_failed".into()
                    }
                }),
            };
            if finished && catalogs.library(&id).and_then(|db| {
                db.execute("DELETE FROM semantic_resume", [])?;
                Ok(())
            }).is_err() {
                status = "index_failed".into();
            }
            jobs.metrics.lock().unwrap().insert(id.clone(), metrics);
            states.insert(id, status);
            *active = None;
        });
        Ok(())
    }
    fn running(&self, id: &str) -> bool {
        self.state
            .lock()
            .unwrap()
            .get(id)
            .is_some_and(|v| v == "running")
    }
    fn run(
        &self,
        catalogs: &Catalogs,
        id: &str,
        worker: &Supervisor,
        batch: usize,
        retry: bool,
        scope: Option<Scope>,
        metrics: &mut IndexMetrics,
    ) -> Result<String> {
        let phase = Instant::now();
        rpc(worker, json!({"action":"load"}))?;
        metrics.model_load_ms = milliseconds(phase);
        let mut db = catalogs.library(id)?;
        {
            let phase = Instant::now();
            let tx = db.transaction()?;
            tx.execute_batch("CREATE TEMP TABLE requested(root INTEGER,path TEXT,sha BLOB,PRIMARY KEY(sha,root,path))")?;
            if let Some(rows) = scope {
                let mut insert =
                    tx.prepare("INSERT OR IGNORE INTO requested VALUES(?1,?2,unhex(?3))")?;
                for (root, path, sha) in rows {
                    insert.execute(params![root, path, sha])?;
                }
            } else {
                tx.execute_batch(
                    "INSERT OR IGNORE INTO requested SELECT root_id,path,sha FROM semantic_assets",
                )?;
            }
            for table in ["semantic_vectors", "semantic_failures"] {
                tx.execute(&format!("DELETE FROM {table} WHERE space<>?1 OR sha NOT IN (SELECT sha FROM semantic_assets)"),[SPACE])?;
            }
            if retry {
                tx.execute("DELETE FROM semantic_failures WHERE space=?1 AND sha IN (SELECT sha FROM requested)", [SPACE])?;
            }
            metrics.reused_vectors = tx.query_row(
                "SELECT count(*) FROM semantic_vectors WHERE space=?1 AND sha IN (SELECT sha FROM requested)",
                [SPACE],
                |row| row.get(0),
            )?;
            let commit = Instant::now();
            tx.commit()?;
            metrics.sqlite_commit_us += microseconds(commit);
            metrics.sqlite_write_ms += milliseconds(phase);
        }
        let mut after: Vec<u8> = vec![];
        let profile = std::env::var_os("FRAYO_AI_PROFILE").is_some_and(|value| value == "1");
        let mut checkpoint = IndexCheckpoint::default();
        'indexing: while self.running(id) {
            if checkpoint.due() {
                checkpoint.commit(&mut db, metrics)?;
            }
            let keys = db
                .prepare(
                    "SELECT DISTINCT a.sha FROM semantic_assets a WHERE a.sha>?1 AND a.sha IN (SELECT sha FROM requested)
                AND NOT EXISTS(SELECT 1 FROM semantic_vectors WHERE sha=a.sha AND space=?2)
                AND NOT EXISTS(SELECT 1 FROM semantic_failures WHERE sha=a.sha AND space=?2)
                ORDER BY a.sha LIMIT ?3",
                )?
                .query_map(params![after, SPACE, batch as i64], |r| {
                    r.get::<_, Vec<u8>>(0)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            if keys.is_empty() {
                break;
            }
            after = keys.last().unwrap().clone();
            let mut inputs = vec![];
            let mut hashes = vec![];
            let mut failed = vec![];
            let phase = Instant::now();
            for key in keys {
                if !self.running(id) {
                    break 'indexing;
                }
                // Release the SQLite read snapshot before original-file IO and decoding.
                let sources = {
                    let mut stmt=db.prepare("SELECT directory,identity,path,orientation FROM semantic_assets WHERE sha=?1 AND (root_id,path) IN (SELECT root,path FROM requested WHERE sha=?1) ORDER BY root_id,path")?;
                    let rows = stmt.query_map([&key], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get(3)?))
                    })?;
                    rows.collect::<rusqlite::Result<Vec<_>>>()?
                };
                let mut found = None;
                for (directory, identity, path, orientation) in sources {
                    if !self.running(id) {
                        break 'indexing;
                    }
                    if let Ok(rgb) = pixels(
                        Path::new(&directory),
                        &identity,
                        &path,
                        &key,
                        orientation,
                        &mut metrics.source,
                    ) {
                        found = Some(rgb);
                        break;
                    }
                }
                if let Some(rgb) = found {
                    checkpoint.tones.push((key.clone(), classification::tones(&B64.decode(&rgb)?).join(",")));
                    inputs.push(rgb);
                    hashes.push(key);
                } else {
                    failed.push(key);
                }
            }
            metrics.source_decode_ms += milliseconds(phase);
            if !self.running(id) {
                break;
            }
            let phase = Instant::now();
            let encoded = if inputs.is_empty() {
                vec![]
            } else {
                let output = rpc(worker, json!({"action":"images","images":inputs,"profile":profile}))?;
                if let Some(timings) = output.get("timings").and_then(Value::as_object) {
                    for (name, value) in timings {
                        if let Some(duration) = value.as_u64() {
                            *metrics.worker.entry(name.clone()).or_default() += duration;
                        }
                    }
                }
                vectors(&output, hashes.len())?
            };
            metrics.inference_rpc_ms += milliseconds(phase);
            if !self.running(id) {
                break;
            }
            checkpoint.stage(hashes, encoded, failed);
        }
        checkpoint.commit(&mut db, metrics)?;
        // Persist the suggestions before announcing completion even when Studio
        // has switched albums. A failed refresh leaves committed vectors intact.
        if self.running(id) {
            db.execute_batch(classification::SCHEMA)?;
            db.execute_batch("CREATE INDEX IF NOT EXISTS temp.requested_sha ON requested(sha)")?;
            classification::refresh_scores(&mut db, worker, true, || self.running(id))?;
        }
        let (total, ready, failed) = counts(&db)?;
        Ok(if failed > 0 {
            "partial"
        } else if total != ready {
            "changes_pending"
        } else {
            "complete"
        }
        .into())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Search {
    text: Option<String>,
    translate: Option<bool>,
    seed: Option<String>,
    top: usize,
    scope: Option<Vec<String>>,
    since: Option<String>,
    until: Option<String>,
    gps: Option<bool>,
    place: Option<[f64; 2]>,
}

pub fn search(db: &mut Connection, worker: &Supervisor, s: Search) -> Result<Value> {
    if !(1..=200).contains(&s.top) {
        return Err("invalid_top_k".into());
    }
    let mut encoded = Value::Null;
    let mut query_mode = Value::Null;
    let text_vector = if let Some(text) = s
        .text
        .as_ref()
        .filter(|t| !t.trim().is_empty() && t.chars().count() <= 512)
    {
        let v = rpc(worker, json!({"action":"text","text":text,"translate":s.translate.unwrap_or(false)}))?;
        encoded = v["encoded_text"].clone();
        query_mode = v["query_mode"].clone();
        Some(vectors(&v, 1)?.remove(0))
    } else {
        None
    };
    let tx = db.transaction()?;
    let (lon, lat) = match s.place {
        None => (None, None),
        Some([x, y]) if (-180.0..=180.0).contains(&x) && (-90.0..=90.0).contains(&y) => {
            let enabled: bool = tx.query_row(
                "SELECT enabled FROM map_preferences WHERE singleton=1",
                [],
                |r| r.get(0),
            )?;
            if !enabled {
                return Err("enable_local_map_first".into());
            }
            (Some(x), Some(y))
        }
        _ => return Err("invalid_location".into()),
    };
    let bytes = match (text_vector, &s.seed) {
        (Some(v), None) => v,
        (None, Some(seed)) => tx
            .query_row(
                "SELECT vector FROM semantic_vectors WHERE space=?1 AND sha=unhex(?2)
            AND EXISTS(SELECT 1 FROM semantic_assets WHERE sha=unhex(?2))",
                params![SPACE, seed],
                |r| r.get(0),
            )
            .optional()?
            .ok_or("seed_not_indexed")?,
        _ => return Err("invalid_query".into()),
    };
    let target = vector(&bytes)?;
    let mut ranked = Vec::new();
    {
        let mut stmt=tx.prepare("SELECT v.sha,v.vector FROM semantic_vectors v WHERE v.space=?1 AND (?2 IS NULL OR v.sha<>unhex(?2))
          AND (?8 IS NULL OR v.sha IN (SELECT unhex(value) FROM json_each(?8)))
          AND EXISTS(SELECT 1 FROM discovery d WHERE d.sha=v.sha AND (?3 IS NULL OR substr(capture_local,1,10)>=?3)
          AND (?4 IS NULL OR substr(capture_local,1,10)<=?4) AND (?5 IS NULL OR (latitude IS NOT NULL AND longitude IS NOT NULL)=?5)
          AND (?6 IS NULL OR (abs(latitude-?7)<=0.5 AND min(abs(longitude-?6),360-abs(longitude-?6))<=0.5)))")?;
        let mut rows = stmt.query(params![
            SPACE,
            s.seed,
            s.since,
            s.until,
            s.gps,
            lon,
            lat,
            s.scope
                .map(|keys| serde_json::to_string(&keys))
                .transpose()?
        ])?;
        while let Some(row) = rows.next()? {
            let bytes = row.get_ref(1)?.as_blob()?;
            if bytes.len() != DIM * 4 {
                continue;
            }
            let score: f32 = bytes
                .chunks_exact(4)
                .zip(&target)
                .map(|(b, t)| f32::from_le_bytes(b.try_into().unwrap()) * t)
                .sum();
            if score.is_finite() {
                ranked.push((score, row.get::<_, Vec<u8>>(0)?));
            }
        }
    }
    let order =
        |a: &(f32, Vec<u8>), b: &(f32, Vec<u8>)| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(&b.1));
    if ranked.len() > s.top {
        ranked.select_nth_unstable_by(s.top, order);
        ranked.truncate(s.top);
    }
    ranked.sort_by(order);
    let mut photos = vec![];
    for (score, sha) in ranked {
        let (root,path):(i64,String)=tx.query_row("SELECT root_id,path FROM discovery WHERE sha=?1
            AND (?2 IS NULL OR substr(capture_local,1,10)>=?2) AND (?3 IS NULL OR substr(capture_local,1,10)<=?3)
            AND (?4 IS NULL OR (latitude IS NOT NULL AND longitude IS NOT NULL)=?4)
            AND (?5 IS NULL OR (abs(latitude-?6)<=0.5 AND min(abs(longitude-?5),360-abs(longitude-?5))<=0.5)) ORDER BY root_id,path LIMIT 1",
            params![sha,s.since,s.until,s.gps,lon,lat],|r|Ok((r.get(0)?,r.get(1)?)))?;
        photos.push(json!({"rootId":root,"path":path,"sha":hex(&sha),"score":score}));
    }
    Ok(
        json!({"photos":photos,"encodedText":encoded,"queryMode":query_mode,"space":SPACE,"basis":if s.seed.is_some(){"image_cosine"}else{"text_cosine"}}),
    )
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
#[path = "semantic_tests.rs"]
mod tests;

pub fn seeds(db: &Connection, after: &str) -> Result<Value> {
    let mut stmt=db.prepare("SELECT lower(hex(v.sha)),(SELECT path FROM semantic_assets a WHERE a.sha=v.sha ORDER BY root_id,path LIMIT 1)
        FROM semantic_vectors v WHERE space=?1 AND sha>coalesce(unhex(?2),x'') AND EXISTS(SELECT 1 FROM semantic_assets a WHERE a.sha=v.sha)
        ORDER BY sha LIMIT 33")?;
    let rows = stmt.query_map(params![SPACE, after], |r| {
        Ok(json!({"sha":r.get::<_,String>(0)?,"path":r.get::<_,String>(1)?}))
    })?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}
