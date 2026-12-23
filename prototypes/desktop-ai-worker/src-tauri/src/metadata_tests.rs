use super::*;
use crate::catalog::Result;
use image::{
    codecs::{jpeg::JpegEncoder, png::PngEncoder, webp::WebPEncoder},
    ExtendedColorType, ImageEncoder,
};

struct Entry(u16, u16, u32, Vec<u8>);

fn text(tag: u16, value: &str) -> Entry {
    let bytes = [value.as_bytes(), &[0]].concat();
    Entry(tag, 2, bytes.len() as u32, bytes)
}

fn short(tag: u16, value: u16) -> Entry {
    Entry(tag, 3, 1, value.to_le_bytes().to_vec())
}
fn long(tag: u16, value: u32) -> Entry {
    Entry(tag, 4, 1, value.to_le_bytes().to_vec())
}
fn rationals(tag: u16, values: &[(u32, u32)]) -> Entry {
    Entry(
        tag,
        5,
        values.len() as u32,
        values
            .iter()
            .flat_map(|(n, d)| [n.to_le_bytes(), d.to_le_bytes()].concat())
            .collect(),
    )
}

fn exif_fixture(include_offset: bool) -> Vec<u8> {
    let base_len = 6;
    let ifd_exif = 8 + 2 + 12 * base_len + 4;
    let mut exif = vec![
        rationals(0x829a, &[(1, 125)]),
        rationals(0x829d, &[(28, 10)]),
        short(0x8827, 400),
        text(0x9003, "2024:04:03 12:34:56"),
        rationals(0x920a, &[(35, 1)]),
        text(0xa434, "Synthetic 35"),
    ];
    if include_offset {
        exif.push(text(0x9011, "+08:00"));
    }
    let ifd_gps = ifd_exif + 2 + 12 * exif.len() + 4;
    let gps = vec![
        text(1, "S"),
        rationals(2, &[(12, 1), (30, 1), (0, 1)]),
        text(3, "E"),
        rationals(4, &[(61, 1), (15, 1), (0, 1)]),
    ];
    let mut bytes = vec![0; ifd_gps + 2 + 12 * gps.len() + 4];
    bytes[..8].copy_from_slice(b"II\x2a\x00\x08\x00\x00\x00");
    fn write_ifd(bytes: &mut Vec<u8>, offset: usize, mut entries: Vec<Entry>) {
        entries.sort_by_key(|item| item.0);
        bytes[offset..offset + 2].copy_from_slice(&(entries.len() as u16).to_le_bytes());
        for (i, Entry(tag, kind, count, data)) in entries.into_iter().enumerate() {
            let cell = offset + 2 + 12 * i;
            bytes[cell..cell + 2].copy_from_slice(&tag.to_le_bytes());
            bytes[cell + 2..cell + 4].copy_from_slice(&kind.to_le_bytes());
            bytes[cell + 4..cell + 8].copy_from_slice(&count.to_le_bytes());
            if data.len() <= 4 {
                bytes[cell + 8..cell + 8 + data.len()].copy_from_slice(&data);
            } else {
                let next = bytes.len() as u32;
                bytes[cell + 8..cell + 12].copy_from_slice(&next.to_le_bytes());
                bytes.extend(data);
            }
        }
    }
    write_ifd(
        &mut bytes,
        8,
        vec![
            text(0x010f, "Synthetic"),
            text(0x0110, "Model A"),
            short(0x0112, 6),
            long(0x0100, 8),
            long(0x8769, ifd_exif as u32),
            long(0x8825, ifd_gps as u32),
        ],
    );
    write_ifd(&mut bytes, ifd_exif, exif);
    write_ifd(&mut bytes, ifd_gps, gps);
    bytes
}

fn encode<E: ImageEncoder>(mut encoder: E, exif: Option<Vec<u8>>) -> Result<()> {
    if let Some(exif) = exif {
        encoder.set_exif_metadata(exif)?;
    }
    encoder.write_image(&[40; 8 * 6 * 3], 8, 6, ExtendedColorType::Rgb8)?;
    Ok(())
}

#[test]
fn extracts_full_metadata_from_jpeg_png_and_webp_without_writing_sources() -> Result<()> {
    let temp = tempfile::tempdir()?;
    for (extension, format) in [
        ("jpg", ImageFormat::Jpeg),
        ("png", ImageFormat::Png),
        ("webp", ImageFormat::WebP),
    ] {
        let path = temp.path().join(format!("full.{extension}"));
        let writer = File::create(&path)?;
        let exif = Some(exif_fixture(true));
        match format {
            ImageFormat::Jpeg => encode(JpegEncoder::new(writer), exif)?,
            ImageFormat::Png => encode(PngEncoder::new(writer), exif)?,
            ImageFormat::WebP => encode(WebPEncoder::new_lossless(writer), exif)?,
            _ => unreachable!(),
        }
        let before = std::fs::read(&path)?;
        let mtime = std::fs::metadata(&path)?.modified()?;
        let result = inspect(&mut File::open(&path)?, format, &AtomicBool::new(false))?.unwrap();
        let e = result.fields;
        assert_eq!(
            (result.width, result.height, result.exif_state),
            (8, 6, "available"),
            "{extension}"
        );
        assert_eq!(e.orientation, Some(6));
        assert_eq!(e.capture_local.as_deref(), Some("2024-04-03T12:34:56"));
        assert_eq!(e.capture_offset.as_deref(), Some("+08:00"));
        assert_eq!(e.capture_utc, Some(1712118896));
        assert_eq!(e.camera_make.as_deref(), Some("Synthetic"));
        assert_eq!(e.camera_model.as_deref(), Some("Model A"));
        assert_eq!(e.lens_model.as_deref(), Some("Synthetic 35"));
        assert_eq!(
            (e.focal_mm, e.aperture, e.exposure_s, e.iso),
            (Some(35.0), Some(2.8), Some(0.008), Some(400))
        );
        assert_eq!((e.latitude, e.longitude), (Some(-12.5), Some(61.25)));
        assert_eq!(std::fs::read(&path)?, before);
        assert_eq!(std::fs::metadata(&path)?.modified()?, mtime);
    }
    Ok(())
}

#[test]
fn no_exif_incomplete_exif_and_damaged_exif_do_not_drop_valid_photo() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let cases = [
        ("missing", None, "missing"),
        ("no-offset", Some(exif_fixture(false)), "available"),
        ("broken", Some(b"truncated EXIF data".to_vec()), "damaged"),
    ];
    for (name, exif, status) in cases {
        let path = temp.path().join(format!("{name}.jpg"));
        encode(JpegEncoder::new(File::create(&path)?), exif)?;
        let result = inspect(
            &mut File::open(&path)?,
            ImageFormat::Jpeg,
            &AtomicBool::new(false),
        )?
        .unwrap();
        assert_eq!(result.exif_state, status);
        assert_eq!(result.fields.capture_utc, None);
        assert!(result.perceptual.is_some());
        if name == "no-offset" {
            assert!(result.fields.capture_local.is_some());
        }
    }
    let damaged = temp.path().join("bad.jpg");
    std::fs::write(&damaged, b"\xff\xd8\xff\xe1")?;
    assert!(inspect(
        &mut File::open(&damaged)?,
        ImageFormat::Jpeg,
        &AtomicBool::new(false)
    )?
    .is_none());
    Ok(())
}

#[test]
fn gps_and_camera_fields_round_trip_through_the_local_catalog() -> Result<()> {
    use crate::{
        catalog::Catalogs,
        scan::{self, Outcome},
    };
    let temp = tempfile::tempdir()?;
    let photos = temp.path().join("source");
    std::fs::create_dir(&photos)?;
    let source = photos.join("metadata.webp");
    encode(
        WebPEncoder::new_lossless(File::create(&source)?),
        Some(exif_fixture(true)),
    )?;
    let catalogs = Catalogs::new(temp.path().join("app"))?;
    let id = catalogs.create("本地图库")?;
    let another = catalogs.create("其他图库")?;
    catalogs.bind(&id, vec![photos])?;
    let root = catalogs.roots(&id)?[0].id;
    assert_eq!(
        scan::scan(&catalogs, &id, root, &AtomicBool::new(false))?,
        Outcome::Complete
    );
    let rows = crate::queries::metadata(&catalogs.library(&id)?, "metadata.webp")?;
    let values = serde_json::to_value(rows)?;
    assert_eq!(values[0]["cameraMake"], "Synthetic");
    assert_eq!(values[0]["lensModel"], "Synthetic 35");
    assert_eq!(values[0]["latitude"], -12.5);
    assert_eq!(values[0]["longitude"], 61.25);
    assert!(crate::queries::metadata(&catalogs.library(&another)?, "metadata.webp")?.is_empty());
    Ok(())
}
