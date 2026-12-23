use crate::{catalog::Result, scan};
use image::{
    codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage, ImageDecoder, ImageReader,
    Limits,
};
use moxcms::{ColorProfile, Layout, TransformOptions};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::{Component, Path, PathBuf},
};
use uuid::Uuid;

const SOURCE_LIMIT: u64 = 128 * 1024 * 1024;
const DECODE_LIMIT: u64 = 400 * 1024 * 1024;
pub(crate) const MAX_OUTPUT: usize = 50 * 1024 * 1024;

#[derive(Clone, Deserialize, Serialize)]
pub struct Part {
    pub sha256: String,
    pub bytes: usize,
    pub mime: String,
    pub width: u32,
    pub height: u32,
}

pub struct Source {
    pub root: String,
    pub identity: String,
    pub path: String,
    pub sha: String,
}

pub fn checksum(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut text = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(text, "{byte:02x}").expect("writing to String");
    }
    text
}

fn source_bytes(source: &Source) -> Result<Vec<u8>> {
    let root = PathBuf::from(&source.root);
    let relative = Path::new(&source.path);
    if relative
        .components()
        .any(|piece| !matches!(piece, Component::Normal(_)))
        || scan::root_identity(&root)? != (root.clone(), source.identity.clone())
    {
        return Err("来源目录身份已变化".into());
    }
    let file = scan::open_verified(&root, &root.join(relative))?;
    if file.metadata()?.len() > SOURCE_LIMIT {
        return Err("原图超过发布副本输入大小上限".into());
    }
    let mut bytes = Vec::new();
    file.take(SOURCE_LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > SOURCE_LIMIT || !checksum(&bytes).eq_ignore_ascii_case(&source.sha) {
        return Err("原图已变化，请先重新扫描".into());
    }
    Ok(bytes)
}

fn decode(bytes: &[u8]) -> Result<DynamicImage> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    if !matches!(
        reader.format(),
        Some(image::ImageFormat::Jpeg | image::ImageFormat::Png | image::ImageFormat::WebP)
    ) {
        return Err("发布副本仅支持 JPEG、PNG、WebP".into());
    }
    let mut limits = Limits::default();
    limits.max_alloc = Some(DECODE_LIMIT);
    reader.limits(limits);
    let mut decoder = reader.into_decoder()?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > 64_000_000 || decoder.total_bytes() > DECODE_LIMIT {
        return Err("原图超过发布副本解码预算".into());
    }
    let profile = decoder.icc_profile()?;
    let orientation = decoder.orientation()?;
    let mut decoded = DynamicImage::from_decoder(decoder)?;
    decoded.apply_orientation(orientation);
    let alpha = decoded.color().has_alpha().then(|| decoded.to_rgba8());
    let mut rgb = decoded.to_rgb8();
    if let Some(icc) = profile {
        let input = ColorProfile::new_from_slice(&icc)?;
        let output = ColorProfile::new_srgb();
        let options = TransformOptions::default();
        if input.color_space == moxcms::DataColorSpace::Gray {
            let gray = decoded.to_luma8();
            let transform =
                input.create_transform_8bit(Layout::Gray, &output, Layout::Rgb, options)?;
            transform.transform(gray.as_raw(), rgb.as_mut())?;
        } else {
            let transform =
                input.create_transform_8bit(Layout::Rgb, &output, Layout::Rgb, options)?;
            let mut converted = vec![0; rgb.len()];
            transform.transform(rgb.as_raw(), &mut converted)?;
            rgb = image::RgbImage::from_raw(rgb.width(), rgb.height(), converted)
                .ok_or("ICC 输出无效")?;
        }
    }
    if let Some(alpha) = alpha {
        for (pixel, mask) in rgb.pixels_mut().zip(alpha.pixels()) {
            let opacity = u16::from(mask.0[3]);
            for channel in &mut pixel.0 {
                *channel =
                    ((u16::from(*channel) * opacity + 255 * (255 - opacity) + 127) / 255) as u8;
            }
        }
    }
    Ok(DynamicImage::ImageRgb8(rgb))
}

pub fn blob(root: &Path, digest: &str) -> Result<Vec<u8>> {
    if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("副本摘要无效".into());
    }
    let path = root.join(format!("{digest}.jpg"));
    let file = scan::open_verified(root, &path)?;
    let mut bytes = Vec::new();
    file.take(MAX_OUTPUT as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_OUTPUT || checksum(&bytes) != digest {
        return Err("本地副本校验失败".into());
    }
    Ok(bytes)
}

fn save(root: &Path, digest: &str, bytes: &[u8]) -> Result<()> {
    if blob(root, digest).is_ok() {
        return Ok(());
    }
    let temp = root.join(format!("{}.partial", Uuid::new_v4()));
    let result = (|| -> Result<()> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, root.join(format!("{digest}.jpg")))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub fn copies(
    root: &Path,
    source: &Source,
    cached: Option<Vec<Part>>,
) -> Result<(Vec<Part>, bool)> {
    let original = source_bytes(source)?;
    if let Some(parts) = cached {
        if parts.len() == 3 && parts.iter().all(|part| blob(root, &part.sha256).is_ok()) {
            return Ok((parts, true));
        }
    }
    let image = decode(&original)?;
    let mut parts = Vec::with_capacity(3);
    for (size, quality) in [(480, 86), (1280, 90), (2560, 93)] {
        let view = if image.width().max(image.height()) > size {
            image.resize(size, size, FilterType::Lanczos3)
        } else {
            image.clone()
        };
        let mut bytes = Vec::new();
        JpegEncoder::new_with_quality(&mut bytes, quality).encode_image(&view)?;
        if bytes.len() > MAX_OUTPUT {
            return Err("生成的 JPEG 超过服务端文件上限".into());
        }
        let sha256 = checksum(&bytes);
        save(root, &sha256, &bytes)?;
        parts.push(Part {
            sha256,
            bytes: bytes.len(),
            mime: "image/jpeg".into(),
            width: view.width(),
            height: view.height(),
        });
    }
    Ok((parts, false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageEncoder, Rgb, RgbImage};

    #[test]
    fn applies_orientation_and_converts_profile_without_emitting_exif() -> Result<()> {
        let mut encoded = Vec::new();
        let mut encoder = JpegEncoder::new_with_quality(&mut encoded, 100);
        encoder.set_icc_profile(ColorProfile::new_display_p3().encode()?)?;
        let tiff = b"II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
        encoder.set_exif_metadata(tiff.to_vec())?;
        let input = DynamicImage::ImageRgb8(RgbImage::from_pixel(60, 30, Rgb([185, 83, 88])));
        encoder.encode_image(&input)?;
        let rgb = decode(&encoded)?;
        assert_eq!((rgb.width(), rgb.height()), (30, 60));
        assert_ne!(rgb.into_rgb8().get_pixel(0, 0).0, [185, 83, 88]);

        let mut output = Vec::new();
        JpegEncoder::new_with_quality(&mut output, 90).encode_image(&decode(&encoded)?)?;
        let mut reader = ImageReader::new(Cursor::new(output))
            .with_guessed_format()?
            .into_decoder()?;
        assert_eq!(reader.dimensions(), (30, 60));
        assert!(reader.icc_profile()?.is_none());
        assert!(reader.exif_metadata()?.is_none());
        assert!(decode(b"invalid image").is_err());
        Ok(())
    }
}
