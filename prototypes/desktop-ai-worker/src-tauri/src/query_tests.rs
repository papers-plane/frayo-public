use super::*;
use crate::{
    catalog::Catalogs,
    scan::{self, Outcome},
};
use image::{codecs::jpeg::JpegEncoder, ImageEncoder, Rgb, RgbImage};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

fn pattern() -> RgbImage {
    RgbImage::from_fn(180, 130, |x, y| {
        let value = if y > 12 + x / 3 && x < 119 { 200 } else { 35 };
        let mark = if (x as i32 - 80).pow(2) + (y as i32 - 43).pow(2) < 430 {
            35
        } else {
            0
        };
        Rgb([(value + mark) as u8, value as u8, (value - mark / 2) as u8])
    })
}

fn jpeg(path: &Path, image: &RgbImage, quality: u8) -> Result<()> {
    JpegEncoder::new_with_quality(fs::File::create(path)?, quality).write_image(
        image.as_raw(),
        image.width(),
        image.height(),
        image::ExtendedColorType::Rgb8,
    )?;
    Ok(())
}

fn scanned(catalogs: &Catalogs, id: &str) -> Result<()> {
    for root in catalogs.roots(id)? {
        assert_eq!(
            scan::scan(catalogs, id, root.id, &AtomicBool::new(false))?,
            Outcome::Complete
        );
    }
    Ok(())
}

fn setup(temp: &tempfile::TempDir) -> Result<(Catalogs, String, PathBuf, PathBuf)> {
    let catalogs = Catalogs::new(temp.path().join("app"))?;
    let first = temp.path().join("first");
    let second = temp.path().join("second");
    fs::create_dir(&first)?;
    fs::create_dir(&second)?;
    let id = catalogs.create("测试")?;
    catalogs.bind(&id, vec![first.clone(), second.clone()])?;
    Ok((catalogs, id, first, second))
}

#[test]
fn detail_resolves_an_exact_bound_photo_without_reopening_the_source() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (catalogs, id, first, second) = setup(&temp)?;
    let jpeg_path = first.join("shared.jpg");
    jpeg(&jpeg_path, &pattern(), 90)?;
    jpeg(&second.join("shared.jpg"), &pattern(), 45)?;
    pattern().save(first.join("wide.png"))?;
    let original = fs::read(&jpeg_path)?;
    scanned(&catalogs, &id)?;
    let roots = catalogs.roots(&id)?;
    let db = catalogs.library(&id)?;
    let item = detail(&db, roots[0].id, "shared.jpg")?;
    assert_eq!(item.metadata.format.as_deref(), Some("jpg"));
    assert_eq!(item.metadata.capture_local, None);
    assert_eq!(item.metadata.latitude, None);
    assert_eq!(item.metadata.bytes, Some(original.len() as i64));
    let digest = crate::digests::sha256(&mut original.as_slice(), &AtomicBool::new(false))?;
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    assert_eq!(item.sha256.as_deref(), Some(hex.as_str()));
    assert_ne!(detail(&db, roots[1].id, "shared.jpg")?.sha256, item.sha256);
    assert_eq!(
        detail(&db, roots[0].id, "wide.png")?
            .metadata
            .format
            .as_deref(),
        Some("png")
    );
    assert!(detail(&db, roots[0].id, "../shared.jpg").is_err());
    assert_eq!(fs::read(&jpeg_path)?, original);
    fs::rename(first, temp.path().join("offline"))?;
    assert_eq!(detail(&db, roots[0].id, "shared.jpg")?.sha256, item.sha256);
    catalogs.unbind(&id, roots[0].id)?;
    assert!(detail(&db, roots[0].id, "shared.jpg").is_err());
    Ok(())
}

#[test]
fn exact_digest_groups_renamed_copies_and_reuses_hardlink_analysis_within_library() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (catalogs, id, first, second) = setup(&temp)?;
    let image = pattern();
    let original = first.join("original.jpg");
    jpeg(&original, &image, 91)?;
    fs::copy(&original, second.join("renamed.jpeg"))?;
    fs::hard_link(&original, second.join("same-physical.jpg"))?;
    jpeg(&second.join("original.jpg"), &image, 46)?;
    scanned(&catalogs, &id)?;
    let mut db = catalogs.library(&id)?;
    let result = groups(&mut db, GroupMode::Exact, 0)?;
    assert_eq!(result.groups.len(), 1);
    assert_eq!(result.groups[0].count, 2);
    assert_eq!(result.groups[0].anchor.path, "original.jpg");
    assert_eq!(result.groups[0].members[0].photo.path, "renamed.jpeg");
    assert_eq!(result.groups[0].members[1].photo.path, "same-physical.jpg");
    let same: i64 = db.query_row(
        "SELECT count(DISTINCT analysis_id) FROM photos WHERE (root_id=1 AND path='original.jpg') OR path='same-physical.jpg'",
        [], |r| r.get(0),
    )?;
    assert_eq!(same, 1);
    let another = catalogs.create("分离")?;
    catalogs.bind(&another, vec![first.clone()])?;
    scanned(&catalogs, &another)?;
    assert!(
        groups(&mut catalogs.library(&another)?, GroupMode::Exact, 0)?
            .groups
            .is_empty()
    );
    let old_bytes = fs::read(&original)?;
    let hash: Vec<u8> = db.query_row(
        "SELECT sha256 FROM analysis a JOIN photos p ON p.analysis_id=a.id WHERE p.root_id=1",
        [],
        |r| r.get(0),
    )?;
    let expected: [u8; 32] = <sha2::Sha256 as sha2::Digest>::digest(&old_bytes).into();
    assert_eq!(hash, expected);
    catalogs.unbind(&id, 2)?;
    assert!(groups(&mut db, GroupMode::Exact, 0)?.groups.is_empty());
    assert_eq!(fs::read(&original)?, old_bytes);
    Ok(())
}

#[test]
fn similar_groups_find_compression_resize_and_light_edit_without_merging_exact_copies() -> Result<()>
{
    let temp = tempfile::tempdir()?;
    let (catalogs, id, first, second) = setup(&temp)?;
    let original = pattern();
    let source = first.join("anchor.jpg");
    jpeg(&source, &original, 93)?;
    jpeg(&first.join("compressed.jpg"), &original, 49)?;
    let smaller = image::imageops::resize(&original, 90, 65, image::imageops::FilterType::Triangle);
    jpeg(&second.join("resized.jpg"), &smaller, 81)?;
    let edited = image::imageops::brighten(&original, 13);
    jpeg(&second.join("light-edit.jpg"), &edited, 85)?;
    let other = image::imageops::flip_vertical(&original);
    jpeg(&second.join("unrelated.jpg"), &other, 85)?;
    fs::copy(&source, second.join("exact-copy.jpg"))?;
    scanned(&catalogs, &id)?;
    let result = groups(&mut catalogs.library(&id)?, GroupMode::Similar, 0)?;
    let anchor = result
        .groups
        .iter()
        .find(|group| group.anchor.path == "anchor.jpg")
        .unwrap();
    let matches: Vec<_> = anchor
        .members
        .iter()
        .map(|m| m.photo.path.as_str())
        .collect();
    for expected in ["compressed.jpg", "resized.jpg", "light-edit.jpg"] {
        assert!(matches.contains(&expected), "{expected}: {matches:?}");
    }
    assert!(!matches.contains(&"exact-copy.jpg"));
    assert!(!matches.contains(&"unrelated.jpg"));
    assert!(result.next_offset.is_none());
    Ok(())
}

#[test]
fn forced_rescan_replaces_changed_bytes_with_same_size_and_mtime() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (catalogs, id, first, _) = setup(&temp)?;
    let photo = first.join("image.png");
    pattern().save(&photo)?;
    let bytes = fs::read(&photo)?;
    let mtime = fs::metadata(&photo)?.modified()?;
    scanned(&catalogs, &id)?;
    let sha = || -> Result<Vec<u8>> {
        Ok(catalogs.library(&id)?.query_row(
            "SELECT sha256 FROM analysis a JOIN photos p ON p.analysis_id=a.id WHERE p.path='image.png'", [], |r| r.get(0)
        )?)
    };
    let previous = sha()?;
    // Change a CRC byte on the final PNG chunk. The readable image header and byte count remain.
    let mut changed = bytes.clone();
    *changed.last_mut().unwrap() ^= 1;
    fs::write(&photo, changed)?;
    fs::OpenOptions::new()
        .write(true)
        .open(&photo)?
        .set_modified(mtime)?;
    scanned(&catalogs, &id)?;
    assert_eq!(sha()?, previous);
    assert_eq!(
        scan::recheck(&catalogs, &id, 1, &AtomicBool::new(false))?,
        Outcome::Complete
    );
    assert_ne!(sha()?, previous);
    Ok(())
}

#[test]
#[ignore = "optional read-only check against an explicitly supplied manual test directory"]
fn supplied_manual_directory_is_read_only_and_analyzed() -> Result<()> {
    let source = PathBuf::from(std::env::var("FRAYO_P22_SAMPLE_DIR")?);
    let tmp = tempfile::tempdir()?;
    let catalogs = Catalogs::new(tmp.path().join("app"))?;
    let id = catalogs.create("本地验收只读")?;
    catalogs.bind(&id, vec![source])?;
    scanned(&catalogs, &id)?;
    let db = catalogs.library(&id)?;
    let (count, digests, perceptual): (i64,i64,i64) = db.query_row(
        "SELECT count(*),count(a.sha256),count(a.perceptual) FROM photos p JOIN analysis a ON p.analysis_id=a.id WHERE p.state='valid'",
        [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    )?;
    assert!(count > 0);
    assert_eq!(digests, count);
    println!(
        "manual-source aggregates: indexed={count}, SHA-256={digests}, perceptual={perceptual}"
    );
    Ok(())
}
