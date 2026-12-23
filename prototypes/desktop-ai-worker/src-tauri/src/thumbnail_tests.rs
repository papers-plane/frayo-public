use super::*;
use image::{Rgb, RgbImage, Rgba, RgbaImage};
use std::{fs::File, time::Instant};

struct Fixture {
    _temp: tempfile::TempDir,
    catalogs: Catalogs,
    library: String,
    source: PathBuf,
    root: i64,
}

impl Fixture {
    fn new() -> Result<Self> {
        let tmp = tempfile::tempdir()?;
        let (catalogs, library, source, root) = setup(tmp.path())?;
        Ok(Self {
            _temp: tmp,
            catalogs,
            library,
            source,
            root,
        })
    }

    fn scan(&self) -> Result<()> {
        assert_eq!(
            scan::scan(
                &self.catalogs,
                &self.library,
                self.root,
                &AtomicBool::new(false)
            )?,
            scan::Outcome::Complete
        );
        Ok(())
    }

    fn generate(&self) -> Result<Progress> {
        run(
            &self.catalogs,
            &self.library,
            self.root,
            &AtomicBool::new(false),
            |_| {},
        )
    }

    fn preview(&self, filename: &str, edge: u32) -> Result<DynamicImage> {
        Ok(image::load_from_memory(&read_preview(
            &self.catalogs,
            &self.library,
            self.root,
            Some(filename),
            edge,
            None,
            None,
        )?)?)
    }
}

fn setup(root: &Path) -> Result<(Catalogs, String, PathBuf, i64)> {
    let catalogs = Catalogs::new(root.join("app"))?;
    let library = catalogs.create("缩略图验证图库")?;
    let source = root.join("photos");
    fs::create_dir(&source)?;
    catalogs.bind(&library, vec![source.clone()])?;
    let root_id = catalogs.roots(&library)?[0].id;
    Ok((catalogs, library, source, root_id))
}

#[test]
fn generates_all_sizes_with_ratio_orientation_and_alpha_and_keeps_originals() -> Result<()> {
    let f = Fixture::new()?;
    let name = "turned.jpg";
    let path = f.source.join(name);
    let image = RgbImage::from_pixel(1600, 800, Rgb([20, 70, 110]));
    let mut encoder = JpegEncoder::new(File::create(&path)?);
    // TIFF EXIF orientation 6 (90 degrees clockwise).
    encoder.set_exif_metadata(b"II\x2a\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x06\x00\x00\x00\x00\x00\x00\x00".to_vec())?;
    encoder.write_image(&image, 1600, 800, image::ExtendedColorType::Rgb8)?;
    let png = f.source.join("alpha.png");
    RgbaImage::from_pixel(50, 25, Rgba([15, 130, 55, 90])).save(&png)?;
    RgbImage::from_pixel(480, 960, Rgb([240, 150, 45])).save(f.source.join("portrait.webp"))?;
    fs::write(f.source.join("not-supported.gif"), b"ignored")?;
    let before = fs::read(&path)?;
    let mtime = fs::metadata(&path)?.modified()?;
    f.scan()?;
    assert_eq!(f.generate()?.generated, 3);
    for edge in SIZES {
        let scaled = f.preview(name, edge)?;
        assert_eq!((scaled.width(), scaled.height()), (edge / 2, edge));
    }
    let alpha = f.preview("alpha.png", 1280)?.to_rgba8();
    assert_eq!(alpha.dimensions(), (50, 25));
    assert_eq!(alpha.get_pixel(0, 0).0[3], 90);
    assert!(f.preview("portrait.webp", 256)?.height() > f.preview("portrait.webp", 256)?.width());
    assert!(f.preview("not-supported.gif", 256).is_err());
    assert_eq!(fs::read(&path)?, before);
    assert_eq!(fs::metadata(&path)?.modified()?, mtime);
    assert_eq!(fs::read_dir(&f.source)?.count(), 4);
    assert_eq!(f.catalogs.roots(&f.library)?[0].present, 3);
    Ok(())
}

#[test]
fn reuse_change_corruption_rebuild_and_restart_follow_catalog_digest() -> Result<()> {
    let f = Fixture::new()?;
    let name = "photo.png";
    let original = f.source.join(name);
    RgbImage::from_pixel(320, 160, Rgb([12, 34, 56])).save(&original)?;
    f.scan()?;
    assert_eq!(f.generate()?.generated, 1);
    assert_eq!(f.generate()?.reused, 1);
    let db = f.catalogs.library(&f.library)?;
    let digest: [u8; 32] = db.query_row("SELECT sha256 FROM analysis", [], |r| r.get(0))?;
    let cache = cache_root(&f.catalogs, &f.library, false)?;
    let paths = files(&cache, &cache_key(&digest), false)?;
    let untouched = fs::metadata(&paths[0])?.modified()?;
    fs::write(&paths[1], [0u8; 100])?;
    assert!(f.preview(name, 640).is_err());
    assert_eq!(f.generate()?.generated, 1);
    assert_eq!(fs::metadata(&paths[0])?.modified()?, untouched);
    let reopened = Catalogs::new(f.catalogs.data_path().to_owned())?;
    assert_eq!(
        run(
            &reopened,
            &f.library,
            f.root,
            &AtomicBool::new(false),
            |_| {}
        )?
        .reused,
        1
    );
    RgbImage::from_pixel(240, 300, Rgb([190, 24, 72])).save(&original)?;
    f.scan()?;
    assert!(f.preview(name, 256).is_err());
    assert_eq!(f.generate()?.generated, 1);
    let new = f.preview(name, 256)?;
    assert_eq!((new.width(), new.height()), (205, 256));
    assert!(read_preview(
        &f.catalogs,
        &f.library,
        f.root,
        Some(name),
        1280,
        Some(&cache_key(&digest)),
        Some(&AtomicBool::new(false)),
    )
    .is_err());
    Ok(())
}

#[test]
fn idle_gallery_regenerates_an_evicted_preview_without_rewriting_original_or_siblings() -> Result<()> {
    let f = Fixture::new()?;
    let name = "evicted.png";
    let original = f.source.join(name);
    RgbImage::from_pixel(320, 160, Rgb([12, 34, 56])).save(&original)?;
    let before = fs::read(&original)?;
    f.scan()?;
    assert_eq!(f.generate()?.generated, 1);
    let digest: [u8; 32] = f.catalogs.library(&f.library)?.query_row(
        "SELECT sha256 FROM analysis", [], |row| row.get(0)
    )?;
    let key = cache_key(&digest);
    let paths = files(&cache_root(&f.catalogs, &f.library, false)?, &key, false)?;
    let expected = f.preview(name, 256)?.into_rgb8();
    fs::remove_file(&paths[0])?;
    fs::remove_file(&paths[1])?;
    let bytes = read_preview(&f.catalogs, &f.library, f.root, Some(name), 256, Some(&key), None)?;
    assert_eq!(image::load_from_memory(&bytes)?.into_rgb8(), expected);
    assert!(paths[0].is_file());
    assert!(!paths[1].exists());
    assert_eq!(fs::read(original)?, before);
    Ok(())
}

#[test]
fn pauses_at_completed_image_resumes_and_keeps_catalog_on_read_failure() -> Result<()> {
    let f = Fixture::new()?;
    let a = f.source.join("a.png");
    let b = f.source.join("b.png");
    RgbImage::from_pixel(320, 160, Rgb([20, 30, 40])).save(&a)?;
    RgbImage::from_pixel(400, 160, Rgb([60, 80, 90])).save(&b)?;
    f.scan()?;
    let cancel = AtomicBool::new(false);
    let stopped = run(&f.catalogs, &f.library, f.root, &cancel, |p| {
        if p.generated == 1 {
            cancel.store(true, Ordering::Relaxed);
        }
    })?;
    assert_eq!((stopped.status, stopped.generated), ("paused", 1));
    fs::rename(&b, f.source.join("temporary.png"))?;
    let failed = f.generate()?;
    assert_eq!(
        (failed.status, failed.reused, failed.failed),
        ("partial", 1, 1)
    );
    assert_eq!(f.catalogs.roots(&f.library)?[0].present, 2);
    fs::rename(f.source.join("temporary.png"), &b)?;
    let retry = f.generate()?;
    assert_eq!(
        (retry.status, retry.reused, retry.generated),
        ("complete", 1, 1)
    );
    Ok(())
}

#[test]
fn identical_paths_share_library_cache_and_detached_sources_cannot_read_previews() -> Result<()> {
    let f = Fixture::new()?;
    let copy = f.source.join("copy.jpg");
    RgbImage::from_pixel(64, 32, Rgb([20, 40, 90])).save(&copy)?;
    fs::copy(&copy, f.source.join("duplicate.jpg"))?;
    f.scan()?;
    let p = f.generate()?;
    assert_eq!((p.generated, p.reused), (1, 1));
    f.catalogs.unbind(&f.library, f.root)?;
    assert!(f.preview("copy.jpg", 256).is_err());
    Ok(())
}

#[test]
#[ignore = "opt-in controlled 100 / 1000 / 10000 source benchmark"]
fn thumbnail_scale_benchmark() -> Result<()> {
    for count in [100, 1_000, 10_000] {
        let f = Fixture::new()?;
        for index in 0..count {
            let target = f.source.join(format!("asset-{index:05}.png"));
            if index < 100 {
                RgbImage::from_pixel(320, 180, Rgb([index as u8, 40, 150])).save(target)?;
            } else {
                fs::hard_link(
                    f.source.join(format!("asset-{:05}.png", index % 100)),
                    target,
                )?;
            }
        }
        f.scan()?;
        let start = Instant::now();
        let cold = f.generate()?;
        let cold_ms = start.elapsed().as_millis();
        let start = Instant::now();
        let warm = f.generate()?;
        let warm_ms = start.elapsed().as_millis();
        assert_eq!((cold.total, cold.generated, cold.failed), (count, 100, 0));
        assert_eq!((warm.total, warm.reused, warm.failed), (count, count, 0));
        println!(
            "paths={count}, unique=100, cold_thumbnail_ms={cold_ms}, warm_integrity_ms={warm_ms}"
        );
    }
    Ok(())
}

#[test]
#[ignore = "opt-in synthetic WebView fixture creation"]
fn seed_thumbnail_webview() -> Result<()> {
    let root = PathBuf::from(std::env::var("FRAYO_P231_SMOKE_ROOT")?);
    fs::create_dir(&root)?;
    let (catalogs, id, source, root_id) = setup(&root)?;
    let image = RgbImage::from_fn(1400, 880, |x, y| {
        let skyline = 380 + (x as i32 - 600).abs() / 4 + (x % 183) as i32 / 5;
        if (y as i32) < skyline {
            Rgb([
                35 + (y / 14) as u8,
                65 + (y / 20) as u8,
                105 + (y / 24) as u8,
            ])
        } else {
            Rgb([
                24 + (x / 160) as u8,
                49 + (x / 130) as u8,
                52 + (y / 85) as u8,
            ])
        }
    });
    image.save(source.join("山野合成样本.jpg"))?;
    assert_eq!(
        scan::scan(&catalogs, &id, root_id, &AtomicBool::new(false))?,
        scan::Outcome::Complete
    );
    Ok(())
}

#[test]
#[ignore = "opt-in isolated P2.3.3 native smoke catalog"]
fn seed_inspector_webview() -> Result<()> {
    let data = PathBuf::from(std::env::var("FRAYO_P233_SMOKE_DATA")?);
    let sources = PathBuf::from(std::env::var("FRAYO_P233_SMOKE_SOURCES")?);
    fs::create_dir(&data)?;
    let catalogs = Catalogs::new(data)?;
    for (name, folder) in [
        ("合成照片 A", "a"),
        ("合成照片 B", "b"),
        ("合成大图库", "scale"),
    ] {
        let library = catalogs.create(name)?;
        catalogs.bind(&library, vec![sources.join(folder)])?;
        let root = catalogs.roots(&library)?[0].id;
        let cancel = AtomicBool::new(false);
        assert_eq!(
            scan::scan(&catalogs, &library, root, &cancel)?,
            scan::Outcome::Complete
        );
        if folder != "a" {
            assert_eq!(
                run(&catalogs, &library, root, &cancel, |_| {})?.status,
                "complete"
            );
        }
        if folder == "scale" {
            catalogs.library(&library)?.execute_batch(
                "WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<9999)
                 INSERT INTO photos(root_id,path,size,fingerprint,format,state,analysis_id)
                 SELECT p.root_id,printf('synthetic-%05d.png',n.i),p.size,p.fingerprint,p.format,p.state,p.analysis_id
                 FROM n CROSS JOIN photos p WHERE p.path='scale.png';",
            )?;
        }
    }
    Ok(())
}

#[test]
fn active_viewport_can_jump_ahead_and_the_sweep_reuses_verified_files() -> Result<()> {
    let f = Fixture::new()?;
    let name = "z.png";
    RgbImage::from_pixel(20, 10, Rgb([1, 2, 3])).save(f.source.join(name))?;
    f.scan()?;
    let sha: String = f.catalogs.library(&f.library)?.query_row(
        "SELECT lower(hex(sha256)) FROM analysis",
        [],
        |r| r.get(0),
    )?;
    let cancel = AtomicBool::new(true);
    let request = || {
        read_preview(
            &f.catalogs,
            &f.library,
            f.root,
            Some(name),
            256,
            Some(&sha),
            Some(&cancel),
        )
    };
    assert!(request().is_err());
    cancel.store(false, Ordering::Relaxed);
    let first = request()?;
    assert_eq!(first, request()?);
    let job = f.generate()?;
    assert_eq!((job.reused, job.generated, job.failed), (1, 0, 0));
    Ok(())
}

#[test]
fn truncated_pixels_report_terminal_preview_failure_after_reopen() -> Result<()> {
    let f = Fixture::new()?;
    let name = "truncated.png";
    let path = f.source.join(name);
    let source = RgbImage::from_fn(256, 192, |x, y| Rgb([(x * y) as u8, x as u8, y as u8]));
    source.save(&path)?;
    let mut bytes = fs::read(&path)?;
    bytes.truncate(bytes.len() / 2);
    fs::write(&path, &bytes)?;
    f.scan()?;
    let result = f.generate()?;
    assert_eq!(
        (result.total, result.failed, result.status),
        (1, 1, "partial")
    );
    let reopened = Catalogs::new(f.catalogs.data_path().to_owned())?;
    let error = read_preview(&reopened, &f.library, f.root, Some(name), 256, None, None)
        .expect_err("corrupt pixels must fail preview");
    assert_eq!(error.to_string(), DECODE_ERROR);
    assert_eq!(fs::read(path)?, bytes);
    Ok(())
}

#[test]
fn large_camera_jpeg_and_mpo_use_the_primary_image_only() -> Result<()> {
    let f = Fixture::new()?;
    let image = RgbImage::from_pixel(7000, 4700, Rgb([210, 60, 20]));
    let mut primary = Vec::new();
    let mut encoder = JpegEncoder::new(&mut primary);
    encoder.set_exif_metadata(b"II\x2a\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x06\x00\x00\x00\x00\x00\x00\x00".to_vec())?;
    encoder.write_image(&image, 7000, 4700, image::ExtendedColorType::Rgb8)?;
    drop(image);
    fs::write(f.source.join("large.jpg"), &primary)?;
    let mut mpo = primary.clone();
    // APP2 MPF signature, followed by the primary JPEG and a differently colored frame.
    mpo.splice(2..2, *b"\xff\xe2\x00\x06MPF\x00");
    JpegEncoder::new(&mut mpo).encode_image(&RgbImage::from_pixel(100, 100, Rgb([0, 200, 0])))?;
    let mpo_path = f.source.join("camera.mpo");
    fs::write(&mpo_path, &mpo)?;
    let modified = fs::metadata(&mpo_path)?.modified()?;
    let cutoff = primary.len() / 2;
    fs::write(f.source.join("truncated.jpg"), &primary[..cutoff])?;

    f.scan()?;
    let report = f.generate()?;
    assert_eq!((report.total, report.generated, report.failed), (3, 2, 1));
    for name in ["large.jpg", "camera.mpo"] {
        for edge in SIZES {
            let preview = f.preview(name, edge)?.to_rgb8();
            assert_eq!(preview.height(), edge);
            assert!((i64::from(preview.width()) - i64::from(edge) * 4700 / 7000).abs() <= 1);
            let [red, green, _] = preview.get_pixel(preview.width() / 2, edge / 2).0;
            assert!(red > 180 && green < 90);
        }
    }
    assert_eq!(f.generate()?.reused, 2);
    assert_eq!(fs::metadata(&mpo_path)?.modified()?, modified);
    assert_eq!(fs::read(mpo_path)?, mpo);
    Ok(())
}

#[test]
fn oversized_png_is_reduced_with_alpha_and_requires_complete_stream() -> Result<()> {
    let f = Fixture::new()?;
    let path = f.source.join("large.png");
    let mut bytes = Vec::new();
    {
        use std::io::Write;
        let mut encoder = png::Encoder::new(&mut bytes, 7000, 4700);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_compression(png::Compression::Fastest);
        let mut writer = encoder.write_header()?;
        let mut stream = writer.stream_writer()?;
        let row = [220, 30, 60, 128].repeat(7000);
        for _ in 0..4700 {
            stream.write_all(&row)?;
        }
        stream.finish()?;
        writer.finish()?;
    }
    fs::write(&path, &bytes)?;
    f.scan()?;
    let report = f.generate()?;
    assert_eq!((report.generated, report.failed), (1, 0));
    let image = f.preview("large.png", 1280)?.into_rgba8();
    assert_eq!(image.dimensions(), (1280, 859));
    assert_eq!(image.get_pixel(100, 100).0, [220, 30, 60, 128]);
    assert_eq!(f.generate()?.reused, 1);
    assert_eq!(fs::read(&path)?, bytes);

    // Validate the exact failure path without mutating the registered original.
    let truncated = f.source.join("truncated.png");
    fs::write(&truncated, &bytes[..bytes.len() - 12])?;
    let error = reduced_png(&mut File::open(truncated)?, &AtomicBool::new(false))
        .expect_err("a missing IEND must prevent writing the preview");
    assert_eq!(error.to_string(), DECODE_ERROR);
    Ok(())
}
