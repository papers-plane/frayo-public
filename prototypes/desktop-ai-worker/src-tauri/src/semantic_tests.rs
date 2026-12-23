use super::*;
use crate::ai_worker::Backend;
use std::{
    fs,
    path::PathBuf,
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

fn by_seed(sha: String) -> Search {
    Search {
        text: None,
        translate: None,
        seed: Some(sha),
        top: 20,
        since: None,
        until: None,
        gps: None,
        place: None,
        scope: None,
    }
}

#[test]
fn index_checkpoint_keeps_completed_work_atomic_and_resumable() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let catalogs = Catalogs::new(temp.path().into())?;
    let library = catalogs.create("checkpoint fixture")?;
    let mut db = catalogs.library(&library)?;
    db.execute_batch("INSERT INTO roots(id,path,identity) VALUES(1,'fixture','test');
        INSERT INTO analysis(id,cache_key,scan_tag,sha256,exif_state,perceptual_state)
        SELECT value,'test','test',unhex(printf('%064x',value)),'missing','limited' FROM json_each('[1,2,3]');
        INSERT INTO photos(root_id,path,state,analysis_id) SELECT 1,id||'.jpg','valid',id FROM analysis;
        INSERT INTO semantic_resume VALUES(1,4,0,NULL);")?;

    let hash = |suffix| {
        let mut key = vec![0; 32];
        key[31] = suffix;
        key
    };
    let mut checkpoint = IndexCheckpoint::default();
    let mut metrics = IndexMetrics::default();
    let vector = vec![0; DIM * 4];
    checkpoint.stage(vec![hash(1)], vec![vector.clone()], vec![]);
    assert!(!checkpoint.due());
    checkpoint.commit(&mut db, &mut metrics)?;
    checkpoint.stage(vec![hash(2)], vec![vector], vec![hash(3)]);
    assert_eq!(counts(&catalogs.library(&library)?)?, (3, 1, 0));

    db.execute_batch("CREATE TRIGGER reject_failure BEFORE INSERT ON semantic_failures
                      BEGIN SELECT RAISE(ABORT,'fixture'); END;")?;
    assert!(checkpoint.commit(&mut db, &mut metrics).is_err());
    assert_eq!(metrics.sqlite_checkpoints, 1);
    assert_eq!(counts(&catalogs.library(&library)?)?, (3, 1, 0));
    assert!(Jobs::default().status(&db, &library)?["resumable"] == true);

    db.execute_batch("DROP TRIGGER reject_failure")?;
    checkpoint.commit(&mut db, &mut metrics)?;
    assert_eq!(metrics.sqlite_checkpoints, 2);
    assert_eq!(metrics.committed_images, 2);
    assert_eq!(counts(&catalogs.library(&library)?)?, (3, 2, 1));
    assert!(!checkpoint.due());
    Ok(())
}

#[test]
fn paused_task_counts_only_its_saved_distinct_photos() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let catalogs = Catalogs::new(temp.path().into())?;
    let library = catalogs.create("synthetic paused task")?;
    let db = catalogs.library(&library)?;
    db.execute_batch("INSERT INTO roots(id,path,identity) VALUES(1,'fixture','test');
        INSERT INTO analysis(id,cache_key,scan_tag,sha256,exif_state,perceptual_state)
        SELECT value,'test','test',unhex(printf('%064x',value)),'missing','limited' FROM json_each('[1,2,3]');
        INSERT INTO photos(root_id,path,state,analysis_id) SELECT 1,id||'.jpg','valid',id FROM analysis;
        INSERT INTO photos(root_id,path,state,analysis_id) VALUES(1,'copy.jpg','valid',1);")?;
    db.execute("INSERT INTO semantic_vectors(space,sha,dimension,vector)
        VALUES(?1,unhex(printf('%064x',1)),768,zeroblob(3072))", [SPACE])?;
    db.execute("INSERT INTO semantic_failures VALUES(?1,unhex(printf('%064x',2)),'fixture')", [SPACE])?;
    let saved = json!([
        [1, "1.jpg", format!("{:064x}", 1)],
        [1, "copy.jpg", format!("{:064x}", 1)],
        [1, "2.jpg", format!("{:064x}", 2)],
        [1, "missing.jpg", format!("{:064x}", 4)]
    ]);
    db.execute("INSERT INTO semantic_resume VALUES(1,4,0,?1)", [saved.to_string()])?;
    let status = Jobs::default().status(&db, &library)?;
    assert_eq!(status["total"], 3);
    assert_eq!(status["state"], "paused");
    assert_eq!(status["task"], json!({"total":2,"processed":1,"failed":1,"pending":0}));
    db.execute("UPDATE semantic_resume SET scope=NULL", [])?;
    assert_eq!(Jobs::default().status(&db, &library)?["task"]["pending"], 1);
    Ok(())
}

#[test]
fn sqlite_exact_search_at_ten_and_fifty_thousand() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let catalogs = Catalogs::new(temp.path().into())?;
    let worker = Supervisor::default();
    let mut bytes = vec![0; DIM * 4];
    bytes[..4].copy_from_slice(&1f32.to_le_bytes());
    for n in [10000, 50000] {
        let library = catalogs.create("synthetic scale")?;
        let mut db = catalogs.library(&library)?;
        db.execute_batch(&format!("INSERT INTO roots(id,path,identity) VALUES(1,'fixture','test');
          WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<{n})
          INSERT INTO analysis(id,cache_key,scan_tag,sha256,exif_state,perceptual_state)
          SELECT i,'test','test',unhex(printf('%064x',i)),'missing','limited' FROM seq;
          INSERT INTO photos(root_id,path,state,analysis_id) SELECT 1,id||'.jpg','valid',id FROM analysis;"))?;
        db.execute("INSERT INTO semantic_vectors(space,sha,dimension,vector) SELECT ?1,sha256,768,?2 FROM analysis",params![SPACE,bytes])?;
        let begin = Instant::now();
        let result = search(&mut db, &worker, by_seed(format!("{:064x}", 1)))?;
        let elapsed = begin.elapsed();
        let photos = result["photos"].as_array().unwrap();
        assert_eq!(photos.len(), 20);
        assert_eq!(photos[0]["sha"], format!("{:064x}", 2));
        let mut scoped = by_seed(format!("{:064x}", 1));
        scoped.scope = Some(vec![format!("{:064x}", n)]);
        let limited = search(&mut db, &worker, scoped)?;
        assert_eq!(limited["photos"].as_array().unwrap().len(), 1);
        assert_eq!(limited["photos"][0]["sha"], format!("{:064x}", n));
        let used: i64 = db.query_row(
            "SELECT page_count*page_size FROM pragma_page_count,pragma_page_size",
            [],
            |r| r.get(0),
        )?;
        let mut local = by_seed(format!("{:064x}", 1));
        local.place = Some([120., 30.]);
        assert!(search(&mut db, &worker, local).is_err());
        db.execute("UPDATE map_preferences SET enabled=1", [])?;
        db.execute("UPDATE analysis SET capture_local='2020-01-05T12:00:00',latitude=30.,longitude=120. WHERE id=2",[])?;
        let mut local = by_seed(format!("{:064x}", 1));
        local.place = Some([120., 30.]);
        local.since = Some("2020-01-01".into());
        local.gps = Some(true);
        let filtered = search(&mut db, &worker, local)?;
        assert_eq!(filtered["photos"].as_array().unwrap().len(), 1);
        eprintln!(
            "synthetic SQLite n={n} top20={}ms catalog={used} bytes",
            elapsed.as_millis()
        );
    }
    Ok(())
}

#[test]
#[ignore = "Requires pinned local weights and licensed photo evaluation directory"]
fn real_siglip_acceptance() -> Result<()> {
    let evaluation = PathBuf::from(std::env::var("FRAYO_P31_EVAL")?);
    let labels: Vec<Value> =
        serde_json::from_slice(&fs::read(evaluation.join("attribution-and-labels.json"))?)?;
    assert!((20..=100).contains(&labels.len()));
    let temp = tempfile::tempdir()?;
    let catalogs = Catalogs::new(temp.path().join("catalogs"))?;
    let id = catalogs.create("evaluation")?;
    let originals = evaluation.join("photos");
    let cancel = AtomicBool::new(false);
    let fixture = temp.path().join("copies");
    fs::create_dir(&fixture)?;
    for item in &labels {
        fs::copy(
            originals.join(item["file"].as_str().unwrap()),
            fixture.join(item["file"].as_str().unwrap()),
        )?;
    }
    catalogs.bind(&id, vec![fixture.clone()])?;
    let scan_start = Instant::now();
    scan::scan(&catalogs, &id, 1, &cancel)?;
    let scan_ms = milliseconds(scan_start);
    let worker = Arc::new(Supervisor::default());
    let cuda = std::env::var("FRAYO_P31_BACKEND").as_deref() == Ok("cuda");
    let start_worker = || -> Result<()> {
        worker.start(
            PathBuf::from(std::env::var("FRAYO_WORKER_PYTHON")?),
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .join("worker/worker.py"),
            if cuda { Backend::Cuda } else { Backend::Cpu },
        )?;
        let t = Instant::now();
        loop {
            let h = serde_json::to_value(worker.health())?;
            if h["status"] == "ready" {
                if cuda {
                    assert!(h["info"]["gpu_name"].as_str().unwrap().contains("RTX 4080"));
                }
                break;
            }
            if h["status"] == "failed" || t.elapsed() > Duration::from_secs(60) {
                return Err("worker_start_failed".into());
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        Ok(())
    };
    start_worker()?;
    let info = rpc(&worker, json!({"action":"load"}))?;
    assert_eq!(info["device"], if cuda { "cuda:0" } else { "cpu" });
    let formats=temp.path().join("format-check");fs::create_dir(&formats)?;
    let (format_root,identity)=scan::root_identity(&formats)?;
    let photo=image::open(originals.join(labels[0]["file"].as_str().unwrap()))?.to_rgb8();
    let mut inputs=vec![];
    for file in ["sample.png","sample.webp"]{
        let path=formats.join(file);photo.save(&path)?;
        let sha=Sha256::digest(fs::read(&path)?);
        inputs.push(pixels(&format_root,&identity,file,&sha,Some(6), &mut SourceTimings::default())?);
        assert_ne!(inputs.last().unwrap(),&pixels(&format_root,&identity,file,&sha,Some(1), &mut SourceTimings::default())?);
    }
    assert!(inputs[0]==inputs[1]);
    let enc=vectors(&rpc(&worker,json!({"action":"images","images":inputs}))?,2)?;
    let dot:f32=vector(&enc[0])?.iter().zip(vector(&enc[1])?).map(|(a,b)|a*b).sum();
    assert!(dot>0.999);
    let jobs = Arc::new(Jobs::default());
    let run = || -> Result<()> {
        jobs.start(catalogs.clone(), id.clone(), worker.clone(), 4, false)?;
        let t = Instant::now();
        while jobs.busy() {
            if t.elapsed() > Duration::from_secs(240) {
                return Err("index_timeout".into());
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        let state = jobs.status(&catalogs.library(&id)?, &id)?;
        assert_eq!(state["state"], "complete", "{state}");
        Ok(())
    };
    let first = &labels[0];
    jobs.start_scoped(catalogs.clone(), id.clone(), worker.clone(), 1, false, Some(vec![(
        1, first["file"].as_str().unwrap().into(), first["sha256"].as_str().unwrap().into(),
    )]))?;
    jobs.interrupt(&id, true)?;
    while jobs.busy() {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(
        jobs.status(&catalogs.library(&id)?, &id)?["state"],
        "paused"
    );
    let restarted_jobs = Arc::new(Jobs::default());
    let saved = restarted_jobs.status(&catalogs.library(&id)?, &id)?;
    assert_eq!(saved["state"], "paused");
    assert_eq!(saved["resumable"], true);
    restarted_jobs.resume(catalogs.clone(), id.clone(), worker.clone())?;
    let deadline = Instant::now() + Duration::from_secs(90);
    while restarted_jobs.busy() {
        assert!(Instant::now() < deadline, "persisted scoped resume timed out");
        std::thread::sleep(Duration::from_millis(20));
    }
    let resumed = restarted_jobs.status(&catalogs.library(&id)?, &id)?;
    assert_eq!(resumed["processed"], 1, "resuming widened the original scope");
    assert_eq!(resumed["resumable"], false);
    jobs.start(catalogs.clone(), id.clone(), worker.clone(), 1, false)?;
    jobs.interrupt(&id, false)?;
    while jobs.busy() {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(
        jobs.status(&catalogs.library(&id)?, &id)?["state"],
        "cancelled"
    );
    let test_file = fixture.join(labels[1]["file"].as_str().unwrap());
    let held = temp.path().join("held.jpg");
    fs::rename(&test_file, &held)?;
    jobs.start(catalogs.clone(), id.clone(), worker.clone(), 4, false)?;
    while jobs.busy() {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(jobs.status(&catalogs.library(&id)?, &id)?["failed"], 1);
    let initial_index = jobs.status(&catalogs.library(&id)?, &id)?["timings"].clone();
    fs::rename(&held, &test_file)?;
    jobs.start(catalogs.clone(), id.clone(), worker.clone(), 4, true)?;
    while jobs.busy() {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(
        jobs.status(&catalogs.library(&id)?, &id)?["state"],
        "complete"
    );
    run()?;
    let mut db = catalogs.library(&id)?;
    let snapshot = |db: &Connection| -> Result<Vec<(Vec<u8>, i64)>> {
        Ok(db
            .prepare("SELECT sha,generated FROM semantic_vectors ORDER BY sha")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?)
    };
    let baseline = snapshot(&db)?;
    assert_eq!(baseline.len(), labels.len());
    worker.stop();
    drop(db);
    start_worker()?;
    run()?;
    db = catalogs.library(&id)?;
    assert_eq!(baseline, snapshot(&db)?);
    let empty = catalogs.create("isolated")?;
    let seed = labels[0]["sha256"].as_str().unwrap().to_string();
    assert!(search(
        &mut catalogs.library(&empty)?,
        &worker,
        by_seed(seed.clone())
    )
    .is_err());
    let similar = search(&mut db, &worker, by_seed(seed.clone()))?;
    assert!(similar["photos"]
        .as_array()
        .unwrap()
        .iter()
        .all(|p| p["sha"] != seed));
    let mut report = vec![];
    let mut query_samples = vec![];
    for (class, zh, en) in [
        ("daisy", "雏菊", "daisies"),
        ("roses", "玫瑰", "roses"),
        ("sunflowers", "向日葵", "sunflowers"),
        ("dandelion", "蒲公英", "dandelions"),
        ("tulips", "郁金香", "tulips"),
    ] {
        let expected: Vec<_> = labels
            .iter()
            .filter(|v| v["category"] == class)
            .map(|v| v["file"].clone())
            .collect();
        for text in [zh.to_string(), en.to_string(), format!("{zh} flower")] {
            let query_start = Instant::now();
            let result = search(
                &mut db,
                &worker,
                Search {
                    text: Some(text.clone()),
                    translate: None,
                    seed: None,
                    top: 5,
                    since: None,
                    until: None,
                    gps: None,
                    place: None,
                    scope: None,
                },
            )?;
            query_samples.push(milliseconds(query_start));
            report.push(
                json!({"query":text,"expected":expected,"results":result,"human_review":null}),
            );
        }
    }
    let health = serde_json::to_value(worker.health())?;
    // Replace only a disposable test copy with a fresh content version.
    let edited = fixture.join(labels[0]["file"].as_str().unwrap());
    let rgb = image::open(&edited)?.to_rgb8();
    let mut output = rgb.clone();
    output.put_pixel(0, 0, image::Rgb([255, 0, 0]));
    output.save(&edited)?;
    scan::scan(&catalogs, &id, 1, &cancel)?;
    run()?;
    let updated = snapshot(&db)?;
    assert_eq!(updated.len(), baseline.len());
    assert_eq!(updated.iter().filter(|r| !baseline.contains(r)).count(), 1);
    for item in &labels {
        let bytes = fs::read(originals.join(item["file"].as_str().unwrap()))?;
        assert_eq!(hex(&Sha256::digest(bytes)), item["sha256"]);
    }
    rpc(&worker, json!({"action":"unload"}))?;
    worker.stop();
    eprintln!("Round04 native phases {}", json!({"backend":if cuda {"cuda"} else {"cpu"},
        "scanMs":scan_ms,"indexWithOneMissingSource":initial_index,"textSearchMs":query_samples}));
    fs::write(
        evaluation.join(if cuda {
            "rtx4080-results.json"
        } else {
            "cpu-results.json"
        }),
        serde_json::to_vec_pretty(
            &json!({"samples":labels.len(),"worker":health,"load":info,"similar":similar,"queries":report}),
        )?,
    )?;
    Ok(())
}

#[test]
#[ignore = "Requires owner-designated read-only source and isolated acceptance profile"]
fn owner_gallery_smoke() -> Result<()> {
    let source = PathBuf::from(std::env::var("FRAYO_P31_SOURCE")?);
    let data = PathBuf::from(std::env::var("FRAYO_P31_SMOKE_DATA")?);
    fs::create_dir(&data)?;
    let catalogs = Catalogs::new(data)?;
    let id = catalogs.create("P3.1 验收图库")?;
    catalogs.select(&id)?;
    catalogs.bind(&id, vec![source.clone()])?;
    fn fingerprints(dir: &Path) -> Result<Vec<(PathBuf, Vec<u8>, std::time::SystemTime)>> {
        let mut files = vec![];
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let ty = entry.file_type()?;
            if ty.is_dir() {
                files.extend(fingerprints(&entry.path())?);
            }
            if ty.is_file() {
                let mut f = fs::File::open(entry.path())?;
                let hash = crate::digests::sha256(&mut f, &AtomicBool::new(false))?;
                files.push((entry.path(), hash.to_vec(), entry.metadata()?.modified()?));
            }
        }
        files.sort();
        Ok(files)
    }
    let before = fingerprints(&source)?;
    scan::scan(&catalogs, &id, 1, &AtomicBool::new(false))?;
    crate::thumbnails::run(&catalogs, &id, 1, &AtomicBool::new(false), |_| {})?;
    let second = catalogs.create("隔离验证")?;
    catalogs.select(&id)?;
    let worker = Arc::new(Supervisor::default());
    let cuda = std::env::var("FRAYO_P31_BACKEND").as_deref() == Ok("cuda");
    worker.start(
        std::env::var("FRAYO_WORKER_PYTHON")?.into(),
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("worker/worker.py"),
        if cuda { Backend::Cuda } else { Backend::Cpu },
    )?;
    let t = Instant::now();
    while serde_json::to_value(worker.health())?["status"] != "ready" {
        if t.elapsed() > Duration::from_secs(45) {
            return Err("startup_timeout".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    if cuda {
        assert!(serde_json::to_value(worker.health())?["info"]["gpu_name"]
            .as_str()
            .unwrap()
            .contains("RTX 4080"));
    }
    let jobs = Arc::new(Jobs::default());
    jobs.start(catalogs.clone(), id.clone(), worker.clone(), 4, false)?;
    let t = Instant::now();
    while jobs.busy() {
        if t.elapsed() > Duration::from_secs(240) {
            return Err("index_timeout".into());
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    let mut db = catalogs.library(&id)?;
    let (total, ready, failed) = counts(&db)?;
    assert!((20..=100).contains(&ready));
    assert_eq!((ready, failed), (total, 0));
    let mut queries = vec![];
    for term in [
        "风景",
        "山脉和湖泊",
        "日落",
        "城市街景",
        "红色花朵",
        "有夕阳的建筑",
        "适合做壁纸的风景",
        "mountains and a lake",
        "日落 city street",
    ] {
        let result = search(
            &mut db,
            &worker,
            Search {
                text: Some(term.into()),
                translate: None,
                seed: None,
                top: 5,
                since: None,
                until: None,
                gps: None,
                place: None,
                scope: None,
            },
        )?;
        assert_eq!(result["photos"].as_array().unwrap().len(), 5);
        queries.push(json!({"query":term,"result":result,"expected":null,"human_review":null}));
    }
    assert_eq!(counts(&catalogs.library(&second)?)?, (0, 0, 0));
    assert!(
        before == fingerprints(&source)?,
        "source integrity mismatch"
    );
    let report = json!({"photos":total,"indexed":ready,"failed":failed,"device":worker.health(),"queries":queries});
    fs::write(
        PathBuf::from(std::env::var("FRAYO_P31_EVAL")?).join(if cuda {
            "owner-rtx4080-private.json"
        } else {
            "owner-cpu-private.json"
        }),
        serde_json::to_vec_pretty(&report)?,
    )?;
    eprintln!("Read-only owner sample: {ready}/{total}, 9 Top-5 queries, all original digests and timestamps preserved.");
    worker.stop();
    Ok(())
}
