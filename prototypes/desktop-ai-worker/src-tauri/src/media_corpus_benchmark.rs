use super::*;
use serde_json::json;
use std::collections::{BTreeMap, HashSet};

#[test]
#[ignore = "requires an explicitly authorized local audit manifest and isolated scratch directory"]
fn benchmark_audited_corpus() -> Result<()> {
    let input =
        fs::read(std::env::var_os("FRAYO_MEDIA_BENCH_MANIFEST").ok_or("missing manifest")?)?;
    let (source, relatives): (PathBuf, Vec<String>) = serde_json::from_slice(&input)?;
    let (root, _) = root_identity(&source)?;
    let scratch =
        fs::canonicalize(std::env::var_os("FRAYO_MEDIA_BENCH_SCRATCH").ok_or("missing scratch")?)?;
    assert!(!scratch.starts_with(&root));
    let temp = tempfile::tempdir_in(scratch)?;
    let catalogs = Catalogs::new(temp.path().join("app"))?;
    let library = catalogs.create("Media benchmark")?;
    catalogs.bind(&library, vec![root.clone()])?;
    let root_id = catalogs.roots(&library)?[0].id;
    let mut db = catalogs.library(&library)?;
    let attempt: i64 = db.query_row(
        "UPDATE roots SET attempt=attempt+1,status='scanning' WHERE id=?1 RETURNING attempt",
        [root_id],
        |row| row.get(0),
    )?;
    let mut job = Scan {
        db: &mut db,
        root_id,
        attempt,
        recursive: false,
        scan_tag: format!("{root_id}:{attempt}"),
        force: false,
    };
    let mut batch = Vec::new();
    let mut seen = HashSet::new();
    let mut counts = BTreeMap::new();
    let mut source_bytes = 0;
    let mut skipped = 0;
    let started = Instant::now();
    let cancel = AtomicBool::new(false);
    for relative in &relatives {
        let path = Path::new(relative);
        assert!(seen.insert(path));
        assert!(path
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_))));
        if let Some(format) = extension_format(path) {
            let record = inspect(&job, &root, &root.join(path), relative, format, &cancel)?;
            *counts.entry(record.observation.state.clone()).or_insert(0) += 1;
            source_bytes += record.observation.size.unwrap_or(0);
            batch.push(record);
            if batch.len() >= SCAN_BATCH_SIZE {
                job.stage_batch(&mut batch)?;
            }
        } else {
            skipped += 1;
        }
    }
    job.stage_batch(&mut batch)?;
    assert_eq!(job.publish(skipped)?, Outcome::Complete);
    let scan = started.elapsed().as_secs_f64();

    let start = Instant::now();
    let mut first = None;
    let cold = crate::thumbnails::run(&catalogs, &library, root_id, &cancel, |p| {
        if p.generated + p.reused > 0 && first.is_none() {
            first = Some(start.elapsed().as_secs_f64());
        }
    })?;
    let cold_seconds = start.elapsed().as_secs_f64();
    let start = Instant::now();
    let warm = crate::thumbnails::run(&catalogs, &library, root_id, &cancel, |_| {})?;
    let warm_seconds = start.elapsed().as_secs_f64();
    let cache_bytes = size_on_disk(&catalogs.data_path().join(&library).join("thumbnails-v1"))?;
    let mut failures = BTreeMap::new();
    for relative in &relatives {
        let path = Path::new(relative);
        let Some(format) = extension_format(path) else {
            continue;
        };
        let registered: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM photos WHERE root_id=?1 AND path=?2 AND state='valid')",
            params![root_id, relative],
            |row| row.get(0),
        )?;
        if registered {
            if let Err(err) = crate::thumbnails::read_preview(
                &catalogs,
                &library,
                root_id,
                Some(relative),
                256,
                None,
                None,
            ) {
                let class = match err.to_string().as_str() {
                    "原图超过缩略图解码预算" => "decode-budget",
                    "原图内容损坏或无法解码" => "decode-error",
                    _ => "other",
                };
                *failures.entry(format!("{format:?}:{class}")).or_insert(0) += 1;
            }
        }
    }
    println!(
        "MEDIA_RESULT {}",
        json!({
            "paths": relatives.len(), "catalog_counts": counts, "skipped_extension": skipped,
            "source_logical_bytes": source_bytes, "scan_seconds": scan,
            "first_background_thumbnail_seconds": first, "cold_seconds": cold_seconds,
            "warm_seconds": warm_seconds, "cold": cold, "warm": warm,
            "preview_failures": failures, "cache_bytes": cache_bytes,
        })
    );
    Ok(())
}

fn size_on_disk(directory: &Path) -> io::Result<u64> {
    let mut size = 0;
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let metadata = entry.metadata()?;
        size += if metadata.is_dir() {
            size_on_disk(&entry.path())?
        } else {
            metadata.len()
        };
    }
    Ok(size)
}
