use super::*;
use image::{Rgb, RgbImage};
use tempfile::TempDir;

#[path = "media_corpus_benchmark.rs"]
mod media_corpus_benchmark;

struct Fixture {
    _temp: TempDir,
    data: PathBuf,
    root: PathBuf,
    catalogs: Catalogs,
    library: String,
    source: i64,
}

impl Fixture {
    fn new() -> Result<Self> {
        let temp = tempfile::tempdir()?;
        let data = temp.path().join("data");
        let root = temp.path().join("photos");
        fs::create_dir(&root)?;
        let catalogs = Catalogs::new(data.clone())?;
        let library = catalogs.create("摄影")?;
        catalogs.bind(&library, vec![root.clone()])?;
        let source = catalogs.roots(&library)?[0].id;
        Ok(Self {
            _temp: temp,
            data,
            root,
            catalogs,
            library,
            source,
        })
    }

    fn scan(&self) -> Result<Outcome> {
        scan(
            &self.catalogs,
            &self.library,
            self.source,
            &AtomicBool::new(false),
        )
    }

    fn summary(&self) -> Result<crate::catalog::RootSummary> {
        Ok(self.catalogs.roots(&self.library)?.remove(0))
    }
}

fn photo(path: &Path, color: [u8; 3]) -> Result<()> {
    RgbImage::from_pixel(16, 12, Rgb(color)).save(path)?;
    Ok(())
}

#[test]
fn libraries_bind_multiple_roots_and_keep_separate_data_after_reopen() -> Result<()> {
    let f = Fixture::new()?;
    let extra = f._temp.path().join("extra");
    fs::create_dir(&extra)?;
    let original = f.root.join("a.jpg");
    photo(&original, [1, 2, 3])?;
    f.catalogs
        .bind(&f.library, vec![extra.clone(), f.root.clone()])?;
    let second = f.catalogs.create("旅行")?;
    f.catalogs.bind(&second, vec![f.root.clone()])?;
    f.catalogs.rename(&second, "旅行回顾")?;
    f.catalogs.select(&second)?;
    assert_eq!(f.scan()?, Outcome::Complete);
    let reopened = Catalogs::new(f.data.clone())?;
    let profile = reopened.profile()?;
    assert_eq!(profile.active_id.as_deref(), Some(second.as_str()));
    assert_eq!(profile.libraries[1].name, "旅行回顾");
    assert_eq!(reopened.roots(&f.library)?.len(), 2);
    assert_eq!(reopened.roots(&f.library)?[0].present, 1);
    assert_eq!(reopened.roots(&second)?[0].present, 0);
    assert!(f.data.join(&second).join("catalog.sqlite").is_file());
    assert!(f.data.join(&f.library).join("catalog.sqlite").is_file());

    reopened.unbind(&f.library, f.source)?;
    assert_eq!(Catalogs::new(f.data.clone())?.roots(&f.library)?.len(), 1);
    assert_eq!(reopened.roots(&second)?.len(), 1);
    assert!(original.is_file());
    Ok(())
}

#[test]
fn first_scan_exposes_bounded_preview_without_committing_incomplete_rows() -> Result<()> {
    let f = Fixture::new()?;
    photo(&f.root.join("a.jpg"), [5, 6, 7])?;
    let db = f.catalogs.library(&f.library)?;
    let cancel = AtomicBool::new(false);
    scan_inner(&f.catalogs, &f.library, f.source, &cancel, false, || {
        let rows = crate::photo_page::incoming(&db, f.source).unwrap();
        assert_eq!(rows.len(), 1);
        let sha: String = db
            .query_row("SELECT lower(hex(sha256)) FROM analysis", [], |r| r.get(0))
            .unwrap();
        let preview = crate::thumbnails::read_preview(
            &f.catalogs,
            &f.library,
            f.source,
            Some("a.jpg"),
            256,
            Some(&sha),
            Some(&cancel),
        )
        .unwrap();
        assert!(!preview.is_empty());
        cancel.store(true, Ordering::Relaxed);
    })?;
    assert_eq!(f.summary()?.present, 0);
    assert!(crate::photo_page::incoming(&db, f.source)?.is_empty());
    Ok(())
}

#[test]
fn shallow_scope_excludes_nested_photos() -> Result<()> {
    let f = Fixture::new()?;
    let nested = f.root.join("nested");
    fs::create_dir(&nested)?;
    photo(&nested.join("b.jpg"), [4, 5, 6])?;
    photo(&f.root.join("a.jpg"), [1, 2, 3])?;
    scoped(
        &f.catalogs,
        &f.library,
        f.source,
        &AtomicBool::new(false),
        false,
        false,
        || {},
    )?;
    assert_eq!(f.summary()?.present, 1);
    f.scan()?;
    assert_eq!(f.summary()?.present, 2);
    fs::rename(f.root.join("a.jpg"), f._temp.path().join("moved-a.jpg"))?;
    scoped(
        &f.catalogs,
        &f.library,
        f.source,
        &AtomicBool::new(false),
        false,
        false,
        || {},
    )?;
    assert_eq!((f.summary()?.present, f.summary()?.missing), (1, 1));
    let state = |path: &str| -> Result<String> { Ok(f.catalogs.library(&f.library)?.query_row(
        "SELECT state FROM photos WHERE filename=?1", [path], |r| r.get::<_, String>(0)
    )?) };
    assert_eq!(state("b.jpg")?, "valid");
    assert_eq!(state("a.jpg")?, "missing");
    Ok(())
}

#[test]
fn recognizes_recursive_formats_and_leaves_source_bytes_and_mtime_unchanged() -> Result<()> {
    let f = Fixture::new()?;
    let nested = f.root.join("子目录");
    fs::create_dir(&nested)?;
    let source = nested.join("a.JPG");
    photo(&source, [1, 2, 3])?;
    photo(&nested.join("b.jpeg"), [2, 3, 4])?;
    photo(&nested.join("c.png"), [3, 4, 5])?;
    photo(&nested.join("d.webp"), [4, 5, 6])?;
    fs::write(nested.join("bad.jpg"), b"bad image")?;
    fs::copy(&source, nested.join("spoof.png"))?;
    fs::write(nested.join("ignored.txt"), b"ignore me")?;
    fs::write(nested.join("unsupported.TIFF"), b"recognize filename for skip count")?;
    let before = fs::read(&source)?;
    let mut mpo = before.clone();
    mpo.extend_from_slice(&before);
    fs::write(nested.join("primary.MPO"), mpo)?;
    fs::write(nested.join("bad.mpo"), b"MPO extension without JPEG bytes")?;
    let mtime = fs::metadata(&source)?.modified()?;
    assert_eq!(f.scan()?, Outcome::Complete);
    let summary = f.summary()?;
    assert_eq!(summary.skipped, 1);
    assert_eq!(
        (summary.present, summary.invalid, summary.missing),
        (5, 3, 0)
    );
    assert_eq!(fs::read(&source)?, before);
    assert_eq!(fs::metadata(&source)?.modified()?, mtime);
    Ok(())
}

#[test]
fn incrementally_updates_new_changed_and_missing_files() -> Result<()> {
    let f = Fixture::new()?;
    let stable = f.root.join("stable.png");
    let changed = f.root.join("changed.png");
    let gone = f.root.join("gone.png");
    for file in [&stable, &changed, &gone] {
        photo(file, [2, 3, 4])?;
    }
    assert_eq!(f.scan()?, Outcome::Complete);
    // An unchanged valid observation can only stay invalid if its cached classification was reused.
    f.catalogs.library(&f.library)?.execute(
        "UPDATE photos SET state='invalid' WHERE path='stable.png'",
        [],
    )?;
    fs::write(&changed, b"broken")?;
    fs::remove_file(&gone)?;
    photo(&f.root.join("new.webp"), [1, 2, 3])?;
    assert_eq!(f.scan()?, Outcome::Complete);
    let summary = f.summary()?;
    assert_eq!(
        (summary.present, summary.invalid, summary.missing),
        (1, 2, 1)
    );
    Ok(())
}

#[test]
fn pause_keeps_published_rows_and_reuses_checkpoint_after_reopen() -> Result<()> {
    let f = Fixture::new()?;
    let old = f.root.join("old.png");
    photo(&old, [1, 2, 3])?;
    assert_eq!(f.scan()?, Outcome::Complete);
    fs::remove_file(&old)?;
    photo(&f.root.join("new.png"), [2, 3, 4])?;
    let cancel = AtomicBool::new(false);
    let paused = scan_inner(&f.catalogs, &f.library, f.source, &cancel, false, || {
        cancel.store(true, Ordering::Relaxed)
    })?;
    assert_eq!(paused, Outcome::Paused);
    let summary = f.summary()?;
    assert_eq!(
        (summary.scanned, summary.present, summary.missing),
        (1, 1, 0)
    );
    let reopened = Catalogs::new(f.data.clone())?;
    let db = reopened.library(&f.library)?;
    let staged: i64 = db.query_row("SELECT count(*) FROM pending", [], |row| row.get(0))?;
    assert_eq!(staged, 1);
    db.execute(
        "UPDATE pending SET state='invalid' WHERE path='new.png'",
        [],
    )?;
    assert_eq!(
        scan(&reopened, &f.library, f.source, &AtomicBool::new(false))?,
        Outcome::Complete
    );
    let summary = f.summary()?;
    assert_eq!(
        (summary.present, summary.invalid, summary.missing),
        (0, 1, 1)
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM pending", [], |row| row
            .get::<_, i64>(0))?,
        0
    );
    Ok(())
}

#[test]
fn offline_and_replaced_roots_do_not_mark_photos_missing() -> Result<()> {
    let f = Fixture::new()?;
    photo(&f.root.join("a.png"), [1, 2, 3])?;
    assert_eq!(f.scan()?, Outcome::Complete);
    let moved = f._temp.path().join("temporarily-offline");
    fs::rename(&f.root, &moved)?;
    assert_eq!(f.scan()?, Outcome::Offline);
    assert_eq!((f.summary()?.present, f.summary()?.missing), (1, 0));
    fs::create_dir(&f.root)?;
    assert_eq!(f.scan()?, Outcome::Offline);
    assert_eq!((f.summary()?.present, f.summary()?.missing), (1, 0));
    fs::remove_dir(&f.root)?;
    fs::rename(&moved, &f.root)?;
    fs::remove_file(f.root.join("a.png"))?;
    assert_eq!(f.scan()?, Outcome::Complete);
    assert_eq!((f.summary()?.present, f.summary()?.missing), (0, 1));
    Ok(())
}

#[test]
fn publish_failure_rolls_back_snapshot_and_allows_retry() -> Result<()> {
    let f = Fixture::new()?;
    let old = f.root.join("old.png");
    photo(&old, [1, 2, 3])?;
    assert_eq!(f.scan()?, Outcome::Complete);
    fs::remove_file(old)?;
    photo(&f.root.join("next.png"), [4, 5, 6])?;
    let db = f.catalogs.library(&f.library)?;
    db.execute_batch(
        "CREATE TRIGGER abort_publish BEFORE INSERT ON photos
                      BEGIN SELECT RAISE(ABORT,'synthetic db failure'); END;",
    )?;
    assert!(f.scan().is_err());
    let summary = f.summary()?;
    assert_eq!(
        (summary.status.as_str(), summary.present, summary.missing),
        ("error", 1, 0)
    );
    db.execute_batch("DROP TRIGGER abort_publish;")?;
    assert_eq!(f.scan()?, Outcome::Complete);
    assert_eq!((f.summary()?.present, f.summary()?.missing), (1, 1));
    Ok(())
}

#[cfg(windows)]
#[test]
fn unreadable_photo_is_distinct_from_missing_and_recovers() -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let f = Fixture::new()?;
    let path = f.root.join("locked.png");
    photo(&path, [1, 2, 3])?;
    assert_eq!(f.scan()?, Outcome::Complete);
    let locked = OpenOptions::new().read(true).share_mode(0).open(&path)?;
    assert_eq!(f.scan()?, Outcome::Complete);
    let summary = f.summary()?;
    assert_eq!((summary.unavailable, summary.missing), (1, 0));
    drop(locked);
    assert_eq!(f.scan()?, Outcome::Complete);
    assert_eq!(f.summary()?.present, 1);
    Ok(())
}

#[test]
fn interrupted_process_can_resume_and_discard_stale_checkpoints() -> Result<()> {
    let f = Fixture::new()?;
    let first = f.root.join("first.png");
    photo(&first, [1, 2, 3])?;
    let interrupted = std::panic::catch_unwind(|| {
        scan_inner(
            &f.catalogs,
            &f.library,
            f.source,
            &AtomicBool::new(false),
            false,
            || {
                panic!("synthetic interruption after persisted checkpoint");
            },
        )
    });
    assert!(interrupted.is_err());
    assert_eq!(f.summary()?.status, "scanning");
    assert_eq!(f.summary()?.scanned, 1);
    assert_eq!(f.summary()?.present, 0);
    fs::remove_file(first)?;
    photo(&f.root.join("second.png"), [2, 3, 4])?;
    let reopened = Catalogs::new(f.data.clone())?;
    assert_eq!(
        scan(&reopened, &f.library, f.source, &AtomicBool::new(false))?,
        Outcome::Complete
    );
    let summary = f.summary()?;
    assert_eq!((summary.present, summary.missing), (1, 0));
    let db = reopened.library(&f.library)?;
    let path: String = db.query_row("SELECT path FROM photos", [], |row| row.get(0))?;
    assert_eq!(path, "second.png");
    Ok(())
}

#[test]
fn missing_counts_content_once_across_paths_and_bound_sources() -> Result<()> {
    let f = Fixture::new()?;
    let name = f.root.join("a.png");
    let alias = f.root.join("other.png");
    photo(&name, [2, 4, 8])?;
    f.scan()?;
    fs::rename(&name, &alias)?;
    f.scan()?;
    let row = f.summary()?;
    assert_eq!((row.available, row.missing, row.historical), (1, 0, 1));
    fs::copy(&alias, &name)?;
    f.scan()?;
    let row = f.summary()?;
    assert_eq!((row.present, row.available, row.historical), (2, 1, 0));

    let second = f._temp.path().join("second");
    fs::create_dir(&second)?;
    f.catalogs.bind(&f.library, vec![second.clone()])?;
    let dest = second.join("other.png");
    fs::rename(&alias, &dest)?;
    // Same path now points to different bytes. Keep the displaced identity.
    photo(&name, [4, 8, 16])?;
    f.scan()?;
    let row = f.summary()?;
    assert_eq!((row.available, row.missing, row.historical), (1, 1, 2));
    let root = f.catalogs.roots(&f.library)?[1].id;
    scan(&f.catalogs, &f.library, root, &AtomicBool::new(false))?;
    let reopened = Catalogs::new(f.data.clone())?;
    let both = reopened.roots(&f.library)?;
    assert_eq!(both.iter().map(|r| r.missing).sum::<i64>(), 0);
    let scoped = reopened.roots_in_scope(&f.library, Some(&[f.source]))?;
    assert_eq!(scoped[0].missing, 1);
    fs::rename(&dest, f._temp.path().join("away.png"))?;
    scan(&reopened, &f.library, root, &AtomicBool::new(false))?;
    let rows = reopened.roots(&f.library)?;
    assert_eq!(rows.iter().map(|r| r.missing).sum::<i64>(), 1);
    fs::rename(f._temp.path().join("away.png"), alias)?;
    f.scan()?;
    assert_eq!((f.summary()?.available, f.summary()?.missing), (2, 0));
    Ok(())
}

#[test]
fn overwriting_the_only_path_does_not_reassign_the_old_digest() -> Result<()> {
    let f = Fixture::new()?;
    let path = f.root.join("same.png");
    photo(&path, [1, 2, 3])?;
    f.scan()?;
    fs::rename(&path, f._temp.path().join("saved.png"))?;
    photo(&path, [3, 2, 1])?;
    f.scan()?;
    f.scan()?;
    assert_eq!((f.summary()?.available, f.summary()?.missing), (1, 1));
    fs::rename(
        f._temp.path().join("saved.png"),
        f.root.join("recovered.png"),
    )?;
    f.scan()?;
    assert_eq!((f.summary()?.available, f.summary()?.missing), (2, 0));
    Ok(())
}
