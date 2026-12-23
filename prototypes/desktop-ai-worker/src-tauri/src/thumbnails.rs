use crate::{
    catalog::{Catalogs, Result},
    digests, scan,
};
use image::{
    codecs::{jpeg::JpegEncoder, png::PngEncoder},
    imageops::FilterType,
    metadata::Orientation,
    DynamicImage, ImageDecoder, ImageEncoder, ImageError, ImageReader, Limits,
};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::{
    collections::HashSet,
    fmt::Write as _,
    fs::{self, File, OpenOptions},
    io::{self, BufReader, Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use uuid::Uuid;

const SIZES: [u32; 3] = [256, 640, 1280];
const MAX_BYTES: u64 = 8 * 1024 * 1024;
const DECODE_BYTES: u64 = 160 * 1024 * 1024;
const PIXELS: u64 = 32_000_000;
const BATCH: i64 = 32;
// One foreground decoder plus one background decoder. Recheck under a
// digest stripe so the foreground and the path sweep never encode twice.
static PREVIEW: std::sync::Mutex<()> = std::sync::Mutex::new(());
static STRIPES: [std::sync::Mutex<()>; 64] = [const { std::sync::Mutex::new(()) }; 64];
const CACHE: &str = "thumbnails-v1";
#[path = "preview_cache.rs"]
pub(crate) mod cache;
const DECODE_LIMIT: &str = "原图超过缩略图解码预算";
const DECODE_ERROR: &str = "原图内容损坏或无法解码";

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub total: u64,
    pub generated: u64,
    pub reused: u64,
    pub failed: u64,
    pub status: &'static str,
}

struct Photo {
    relative: String,
    fingerprint: String,
    digest: [u8; 32],
    orientation: Option<u8>,
    decode_state: String,
}

fn photo(row: &rusqlite::Row<'_>) -> rusqlite::Result<Photo> {
    Ok(Photo {
        relative: row.get(0)?,
        fingerprint: row.get(1)?,
        digest: row.get(2)?,
        orientation: row.get(3)?,
        decode_state: row.get(4)?,
    })
}

const PHOTOS: &str = "SELECT p.path,p.fingerprint,a.sha256,a.orientation,a.perceptual_state
 FROM photos p JOIN analysis a ON a.id=p.analysis_id
 JOIN roots r ON r.id=p.root_id
 WHERE p.root_id=?1 AND r.bound=1 AND p.state='valid' AND a.sha256 IS NOT NULL";

pub fn run(
    catalogs: &Catalogs,
    library: &str,
    root: i64,
    cancel: &AtomicBool,
    mut update: impl FnMut(&Progress),
) -> Result<Progress> {
    let db = catalogs.library(library)?;
    let (directory, identity): (String, String) = db.query_row(
        "SELECT path,identity FROM roots WHERE id=?1 AND bound=1",
        [root],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let directory = PathBuf::from(directory);
    let cache = cache_root(catalogs, library, true)?;
    let count_sql = format!("SELECT count(*) FROM ({PHOTOS})");
    let mut progress = Progress {
        total: u64::try_from(db.query_row(&count_sql, [root], |r| r.get::<_, i64>(0))?)?,
        status: "running",
        ..Progress::default()
    };
    update(&progress);
    let mut after = String::new();
    let mut validated = HashSet::new();
    while !cancel.load(Ordering::Relaxed) {
        let sql = format!("{PHOTOS} AND p.path>?2 ORDER BY p.path LIMIT ?3");
        let batch = db
            .prepare(&sql)?
            .query_map(params![root, after, BATCH], photo)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if batch.is_empty() {
            break;
        }
        for photo in batch {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let result = if validated.contains(&photo.digest) {
                Ok(Generated::Reused)
            } else {
                generate(catalogs, &cache, &directory, &identity, &photo, cancel, Request::Sweep)
                    .map(|(result, _)| result)
            };
            if result.is_ok() {
                if validated.len() >= 256 && !validated.contains(&photo.digest) {
                    validated.clear();
                }
                validated.insert(photo.digest);
            }
            if cancel.load(Ordering::Relaxed) && result.is_err() {
                break;
            }
            match result {
                Ok(Generated::New) => progress.generated += 1,
                Ok(Generated::Reused) => progress.reused += 1,
                Err(_) => progress.failed += 1,
            }
            after = photo.relative;
            update(&progress);
        }
    }
    progress.status = if cancel.load(Ordering::Relaxed) {
        "paused"
    } else if progress.failed != 0 {
        "partial"
    } else {
        "complete"
    };
    update(&progress);
    Ok(progress)
}

fn cache_root(catalogs: &Catalogs, library: &str, create: bool) -> Result<PathBuf> {
    // The caller already verified this library with Catalogs::library.
    checked_dir(&catalogs.data_path().join(library), CACHE, create)
}

fn checked_dir(parent: &Path, component: &str, create: bool) -> Result<PathBuf> {
    let path = parent.join(component);
    if create {
        match fs::create_dir(&path) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(err.into()),
        }
    }
    if !path.is_dir() || fs::canonicalize(&path)? != path {
        return Err("缩略图缓存目录异常".into());
    }
    Ok(path)
}

fn cache_key(digest: &[u8; 32]) -> String {
    let mut hex = String::with_capacity(64);
    for byte in digest {
        write!(hex, "{byte:02x}").expect("writing a String");
    }
    hex
}

fn files(cache: &Path, key: &str, create: bool) -> Result<[PathBuf; 3]> {
    let dir = checked_dir(cache, &key[..2], create)?;
    Ok(SIZES.map(|size| dir.join(format!("{key}-{size}.bin"))))
}

enum Generated {
    New,
    Reused,
}

#[derive(Clone, Copy)]
enum Request {
    Sweep,
    Active(usize),
    Idle(usize),
}

fn generate(
    catalogs: &Catalogs,
    cache: &Path,
    root: &Path,
    identity: &str,
    photo: &Photo,
    cancel: &AtomicBool,
    request: Request,
) -> Result<(Generated, Option<Vec<u8>>)> {
    let _stripe = STRIPES[usize::from(photo.digest[0]) % STRIPES.len()]
        .lock()
        .map_err(|_| "缩略图任务异常")?;
    let paths = files(cache, &cache_key(&photo.digest), true)?;
    let requested = match request {
        Request::Sweep => None,
        Request::Active(index) | Request::Idle(index) => Some(index),
    };
    let mut missing = [false; SIZES.len()];
    for (index, path) in paths.iter().enumerate() {
        if matches!(request, Request::Idle(requested) if requested != index) {
            continue;
        }
        match read_cached(cache, path) {
            Ok(bytes) if requested == Some(index) => {
                cache::touch(catalogs, path);
                return Ok((Generated::Reused, Some(bytes)));
            }
            Ok(_) => {}
            Err(_) => missing[index] = true,
        }
    }
    if !missing.iter().any(|&value| value) {
        return Ok((Generated::Reused, None));
    }

    let relative = Path::new(&photo.relative);
    if relative
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
        || scan::root_identity(root)? != (root.to_path_buf(), identity.to_owned())
    {
        return Err("来源目录不可访问或身份已变化".into());
    }
    let path = root.join(relative);
    let mut file = scan::open_verified(root, &path)?;
    if scan::fingerprint(&file, &file.metadata()?)? != photo.fingerprint
        || digests::sha256(&mut file, cancel)? != photo.digest
    {
        return Err("原图已变化，请重新扫描".into());
    }
    file.seek(SeekFrom::Start(0))?;
    let reduced = match reduced_jpeg(&mut file, cancel)? {
        None if photo.decode_state == "limited" => {
            file.seek(SeekFrom::Start(0))?;
            reduced_png(&mut file, cancel)?
        }
        other => other,
    };
    let (image, source_dimensions, icc) = match reduced {
        Some((image, dimensions, icc)) => (image, dimensions, icc),
        None => {
            file.seek(SeekFrom::Start(0))?;
            let image = full_decode(file)?;
            let dimensions = (image.width(), image.height());
            (image, dimensions, None)
        }
    };
    let orientation = photo.orientation.and_then(Orientation::from_exif);
    let mut full_size: Option<Vec<u8>> = None;
    let mut preview = None;
    for (index, size) in SIZES.into_iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err(io::Error::from(io::ErrorKind::Interrupted).into());
        }
        if !missing[index] {
            continue;
        }
        if let Some(ref bytes) = full_size {
            if requested == Some(index) {
                preview = Some(bytes.clone());
            }
            retain_preview(catalogs, &paths, index, bytes, request)?;
            continue;
        }
        let resize = source_dimensions.0 > size || source_dimensions.1 > size;
        let mut view = if image.width() > size || image.height() > size {
            image.resize(size, size, FilterType::Triangle)
        } else {
            image.clone()
        };
        if let Some(orientation) = orientation {
            view.apply_orientation(orientation);
        }
        let bytes = encode(view, icc.as_deref())?;
        if requested == Some(index) {
            if bytes.is_empty() || bytes.len() as u64 > MAX_BYTES {
                return Err("缩略图超出缓存大小限制".into());
            }
            preview = Some(bytes.clone());
        }
        retain_preview(catalogs, &paths, index, &bytes, request)?;
        if !resize {
            full_size = Some(bytes);
        }
    }
    Ok((Generated::New, preview))
}

fn retain_preview(
    catalogs: &Catalogs,
    paths: &[PathBuf; SIZES.len()],
    index: usize,
    bytes: &[u8],
    request: Request,
) -> Result<()> {
    let result = cache::write(catalogs, paths, index, bytes);
    // A foreground caller can render the bounded bytes it owns even when
    // the derivative cannot be retained on disk.
    match request {
        Request::Sweep => result,
        _ => Ok(()),
    }
}

type ReducedPreview = (DynamicImage, (u32, u32), Option<Vec<u8>>);

// Full-pixel budgets for other formats and for JPEG fallback remain fixed.
// Reduced DCT is limited to sequential 8-bit gray and RGB, without the
// source-sized coefficient arrays used by progressive JPEG decoding.
fn reduced_jpeg(file: &mut File, cancel: &AtomicBool) -> Result<Option<ReducedPreview>> {
    use jpeg_decoder::{CodingProcess, Decoder, PixelFormat};
    const MAX_INPUT: u64 = 64 * 1024 * 1024;
    const MAX_SOURCE_PIXELS: u64 = 64_000_000;
    const MAX_SOURCE_EDGE: u32 = 12_000;
    const MAX_SCALED_BYTES: usize = 32 * 1024 * 1024;
    const MAX_ICC_BYTES: usize = 1024 * 1024;

    let input_bytes = file.metadata()?.len();
    let mut signature = [0; 2];
    if input_bytes < 2 {
        return Ok(None);
    }
    file.read_exact(&mut signature)?;
    if signature != [0xff, 0xd8] {
        return Ok(None);
    }
    if input_bytes > MAX_INPUT {
        return Err(DECODE_LIMIT.into());
    }
    file.seek(SeekFrom::Start(0))?;
    let started = Instant::now();
    let mut input = file.take(input_bytes);
    let bounded = BoundedRead {
        input: &mut input,
        cancel,
        started,
    };
    let mut decoder = Decoder::new(BufReader::new(bounded));
    match decoder.read_info() {
        Ok(()) => {}
        Err(jpeg_decoder::Error::Io(error)) if error.kind() == io::ErrorKind::TimedOut => {
            return Err(DECODE_LIMIT.into());
        }
        Err(jpeg_decoder::Error::Io(error)) if cancel.load(Ordering::Relaxed) => {
            return Err(error.into());
        }
        Err(_) => return Ok(None),
    }
    let Some(info) = decoder.info() else {
        return Ok(None);
    };
    let (width, height) = (u32::from(info.width), u32::from(info.height));
    let edge = *SIZES.last().expect("at least one thumbnail size") as u16;
    if info.coding_process != CodingProcess::DctSequential
        || !matches!(info.pixel_format, PixelFormat::L8 | PixelFormat::RGB24)
        || !(u32::from(edge) * 2..=MAX_SOURCE_EDGE).contains(&width.max(height))
        || u64::from(width) * u64::from(height) > MAX_SOURCE_PIXELS
    {
        return Ok(None);
    }
    let (scaled_width, scaled_height) = decoder.scale(edge, edge).map_err(|_| DECODE_ERROR)?;
    let output_bytes =
        usize::from(scaled_width) * usize::from(scaled_height) * info.pixel_format.pixel_bytes();
    if output_bytes > MAX_SCALED_BYTES {
        return Err(DECODE_LIMIT.into());
    }
    decoder.set_max_decoding_buffer_size(MAX_SCALED_BYTES);
    // The first complete JPEG codestream is the primary image for camera MPO.
    // Trailing frames are never followed by offset or decoded here.
    let pixels = decoder.decode().map_err(|error| match error {
        jpeg_decoder::Error::Io(error) if error.kind() == io::ErrorKind::TimedOut => DECODE_LIMIT,
        _ => DECODE_ERROR,
    })?;
    let (w, h) = (u32::from(scaled_width), u32::from(scaled_height));
    let (image, icc) = match info.pixel_format {
        PixelFormat::L8 => (
            image::GrayImage::from_raw(w, h, pixels).map(DynamicImage::ImageLuma8),
            None,
        ),
        PixelFormat::RGB24 => (
            image::RgbImage::from_raw(w, h, pixels).map(DynamicImage::ImageRgb8),
            decoder
                .icc_profile()
                .filter(|bytes| bytes.len() <= MAX_ICC_BYTES),
        ),
        _ => unreachable!("pixel format was checked before decoding"),
    };
    Ok(Some((image.ok_or(DECODE_ERROR)?, (width, height), icc)))
}

struct BoundedRead<'a, R> {
    input: R,
    cancel: &'a AtomicBool,
    started: Instant,
}

impl<R: Read> Read for BoundedRead<'_, R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if self.cancel.load(Ordering::Relaxed) {
            // BufReader retries Interrupted automatically.
            return Err(io::Error::from(io::ErrorKind::ConnectionAborted));
        }
        if self.started.elapsed() >= Duration::from_secs(20) {
            return Err(io::Error::from(io::ErrorKind::TimedOut));
        }
        self.input.read(buffer)
    }
}

// Applies only to PNGs already over the legacy full-image budget. Existing
// successful cache entries retain their format and bytes.
fn reduced_png(file: &mut File, cancel: &AtomicBool) -> Result<Option<ReducedPreview>> {
    const MAX_INPUT: u64 = 64 * 1024 * 1024;
    const MAX_PIXELS: u64 = 64_000_000;
    const MAX_EDGE: u32 = 12_000;
    const MAX_ICC_BYTES: usize = 1024 * 1024;
    let len = file.metadata()?.len();
    let mut signature = [0; 8];
    if len < signature.len() as u64 {
        return Ok(None);
    }
    file.read_exact(&mut signature)?;
    if signature != *b"\x89PNG\r\n\x1a\n" {
        return Ok(None);
    }
    if len > MAX_INPUT {
        return Err(DECODE_LIMIT.into());
    }
    file.seek(SeekFrom::Start(0))?;
    let started = Instant::now();
    let mut decoder = png::Decoder::new_with_limits(
        BufReader::new(BoundedRead {
            input: file,
            cancel,
            started,
        }),
        png::Limits {
            bytes: 4 * 1024 * 1024,
        },
    );
    decoder.set_ignore_text_chunk(true);
    let header = decoder.read_header_info().map_err(png_error)?;
    let (width, height) = (header.width, header.height);
    let area = u64::from(width) * u64::from(height);
    if area <= PIXELS {
        return Ok(None);
    }
    if area > MAX_PIXELS
        || width.max(height) > MAX_EDGE
        || header.interlaced
        || header.bit_depth != png::BitDepth::Eight
        || !matches!(
            header.color_type,
            png::ColorType::Rgb | png::ColorType::Rgba
        )
    {
        return Err(DECODE_LIMIT.into());
    }
    let mut reader = decoder.read_info().map_err(png_error)?;
    let info = reader.info();
    if info.animation_control.is_some() || info.trns.is_some() {
        return Err(DECODE_LIMIT.into());
    }
    let icc = match &info.icc_profile {
        Some(profile) if profile.len() <= MAX_ICC_BYTES => Some(profile.to_vec()),
        Some(_) => return Err(DECODE_LIMIT.into()),
        None => None,
    };
    let edge = SIZES[2];
    let longest = width.max(height);
    let output_edge = |side: u32| ((side * edge + longest / 2) / longest).max(1) as usize;
    let (w, h) = (output_edge(width), output_edge(height));
    let channels = info.color_type.samples();
    let mut reduced = Vec::with_capacity(w * h * channels);
    let mut bins = vec![[0u32; 4]; w];
    // Integer box filtering with premultiplied alpha, unpremultiplied after
    // filtering. Each strip fits in the accumulated sums even at MAX_EDGE.
    let columns: Vec<_> = (0..w)
        .map(|x| x * width as usize / w..(x + 1) * width as usize / w)
        .collect();
    for y in 0..h {
        let rows = (y + 1) * height as usize / h - y * height as usize / h;
        bins.fill([0; 4]);
        for _ in 0..rows {
            if cancel.load(Ordering::Relaxed) || started.elapsed() >= Duration::from_secs(20) {
                return Err(DECODE_LIMIT.into());
            }
            let row = reader.next_row().map_err(png_error)?.ok_or(DECODE_ERROR)?;
            for (sum, span) in bins.iter_mut().zip(&columns) {
                for pixel in
                    row.data()[span.start * channels..span.end * channels].chunks_exact(channels)
                {
                    let alpha = if channels == 4 {
                        u32::from(pixel[3])
                    } else {
                        255
                    };
                    for color in 0..3 {
                        sum[color] += u32::from(pixel[color]) * alpha;
                    }
                    sum[3] += alpha;
                }
            }
        }
        for ([r, g, b, alpha], span) in bins.iter().copied().zip(&columns) {
            reduced.extend([r, g, b].map(|sum| ((sum + alpha / 2) / alpha.max(1)) as u8));
            if channels == 4 {
                let count = (rows * span.len()) as u32;
                reduced.push(((alpha + count / 2) / count) as u8);
            }
        }
    }
    // Validate through IEND before creating a cache entry.
    reader.next_row().map_err(png_error)?;
    reader.finish().map_err(png_error)?;
    let image = if channels == 4 {
        image::RgbaImage::from_raw(w as u32, h as u32, reduced).map(DynamicImage::ImageRgba8)
    } else {
        image::RgbImage::from_raw(w as u32, h as u32, reduced).map(DynamicImage::ImageRgb8)
    };
    Ok(Some((image.ok_or(DECODE_ERROR)?, (width, height), icc)))
}

fn png_error(error: png::DecodingError) -> &'static str {
    match error {
        png::DecodingError::LimitsExceeded => DECODE_LIMIT,
        png::DecodingError::IoError(error) if error.kind() == io::ErrorKind::TimedOut => {
            DECODE_LIMIT
        }
        _ => DECODE_ERROR,
    }
}

impl<R: Seek> Seek for BoundedRead<'_, R> {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        self.input.seek(from)
    }
}

fn full_decode(file: File) -> Result<DynamicImage> {
    let mut reader = ImageReader::new(BufReader::new(file)).with_guessed_format()?;
    if !matches!(
        reader.format(),
        Some(image::ImageFormat::Jpeg | image::ImageFormat::Png | image::ImageFormat::WebP)
    ) {
        return Err("不支持生成缩略图的格式".into());
    }
    let mut limits = Limits::default();
    limits.max_alloc = Some(DECODE_BYTES);
    reader.limits(limits);
    let decoder = reader.into_decoder().map_err(decode_error)?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > PIXELS || decoder.total_bytes() > DECODE_BYTES {
        return Err(DECODE_LIMIT.into());
    }
    Ok(DynamicImage::from_decoder(decoder).map_err(decode_error)?)
}

fn decode_error(error: ImageError) -> &'static str {
    match error {
        ImageError::Limits(_) => DECODE_LIMIT,
        _ => DECODE_ERROR,
    }
}

fn encode(view: DynamicImage, icc: Option<&[u8]>) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    if view.color().has_alpha() {
        let pixels = view.into_rgba8();
        let mut encoder = PngEncoder::new(&mut bytes);
        if let Some(icc) = icc {
            encoder.set_icc_profile(icc.to_vec())?;
        }
        encoder.write_image(
            &pixels,
            pixels.width(),
            pixels.height(),
            image::ExtendedColorType::Rgba8,
        )?;
    } else {
        let pixels = view.into_rgb8();
        let mut encoder = JpegEncoder::new_with_quality(&mut bytes, 83);
        if let Some(icc) = icc {
            encoder.set_icc_profile(icc.to_vec())?;
        }
        encoder.write_image(
            &pixels,
            pixels.width(),
            pixels.height(),
            image::ExtendedColorType::Rgb8,
        )?;
    }
    Ok(bytes)
}

fn write_cached(path: &Path, bytes: &[u8]) -> Result<()> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_BYTES {
        return Err("缩略图超出缓存大小限制".into());
    }
    let parent = path.parent().ok_or("缩略图缓存没有父目录")?;
    let partial = parent.join(format!(".{}.partial", Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&partial)?;
    let result = (|| -> Result<()> {
        file.write_all(&checksum(bytes)?)?;
        file.write_all(bytes)?;
        // Rebuildable cache only. Publish by same-directory rename; an
        // interrupted disk flush is caught by the checksum on every read.
        drop(file);
        fs::rename(&partial, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(partial);
    }
    result
}

fn checksum(bytes: &[u8]) -> io::Result<[u8; 32]> {
    // Bytes are capped before hashing.
    digests::sha256(&mut &*bytes, &AtomicBool::new(false))
}

fn read_cached(cache: &Path, path: &Path) -> Result<Vec<u8>> {
    let file = scan::open_verified(cache, path)?;
    let length = file.metadata()?.len();
    if !(33..=MAX_BYTES + 32).contains(&length) {
        return Err("缩略图缓存大小异常".into());
    }
    let mut blob = Vec::with_capacity(length as usize);
    file.take(MAX_BYTES + 33).read_to_end(&mut blob)?;
    if blob.len() != length as usize || checksum(&blob[32..])? != blob[..32] {
        return Err("缩略图缓存校验失败".into());
    }
    Ok(blob.split_off(32))
}

pub fn read_preview(
    catalogs: &Catalogs,
    library: &str,
    root: i64,
    relative: Option<&str>,
    size: u32,
    expected_sha256: Option<&str>,
    active: Option<&AtomicBool>,
) -> Result<Vec<u8>> {
    let index = SIZES
        .iter()
        .position(|&value| value == size)
        .ok_or("不支持的缩略图规格")?;
    let db: Connection = catalogs.library(library)?;
    if let (Some(path), Some(expected), Some(cancel)) = (relative, expected_sha256, active) {
        // Limit provisional decoding to one background reader and reuse the
        // normal identity, byte digest and decoded-size checks.
        let mut stmt = db.prepare(
            "SELECT p.path,p.fingerprint,a.sha256,a.orientation,a.perceptual_state,r.path,r.identity
            FROM pending p JOIN analysis a ON a.id=p.analysis_id JOIN roots r ON r.id=p.root_id
            WHERE p.root_id=?1 AND p.path=?2 AND p.attempt=r.attempt AND r.bound=1
            AND r.status='scanning' AND p.state='valid' AND lower(hex(a.sha256))=?3
            AND NOT EXISTS(SELECT 1 FROM photos WHERE root_id=?1)",
        )?;
        let mut rows = stmt.query(params![root, path, expected])?;
        if let Some(row) = rows.next()? {
            let image = photo(row)?;
            let dir: String = row.get(5)?;
            let identity: String = row.get(6)?;
            drop(rows);
            if cancel.load(Ordering::Relaxed) {
                return Err("已暂停".into());
            }
            let _guard = PREVIEW.lock().map_err(|_| "缩略图任务异常")?;
            let cache = cache_root(catalogs, library, true)?;
            let (_, bytes) = generate(
                catalogs, &cache, Path::new(&dir), &identity, &image, cancel, Request::Active(index),
            )?;
            return bytes.ok_or_else(|| "缩略图未生成".into());
        }
    }
    let cache =
        cache_root(catalogs, library, active.is_some() || expected_sha256.is_some())
            .map_err(|_| "请先生成该来源的缩略图");
    // Gallery reads seek the composite primary key. The source preview keeps its existing fallback.
    let clause = if relative.is_some() {
        "AND p.path=?2"
    } else {
        "ORDER BY p.path LIMIT 32"
    };
    let sql = format!("{PHOTOS} {clause}");
    let mut query = db.prepare(&sql)?;
    let photos = match relative {
        Some(relative) => query.query_map(params![root, relative], photo)?,
        None => query.query_map([root], photo)?,
    };
    // Release SQLite's read snapshot before waiting for the foreground decoder.
    let batch = photos.collect::<rusqlite::Result<Vec<_>>>()?;
    drop(query);
    for image in batch {
        let key = cache_key(&image.digest);
        if expected_sha256.is_some_and(|expected| expected != key) {
            return Err("照片内容已变化，请重新选择".into());
        }
        if let Ok(cache) = &cache {
            if let Ok(paths) = files(cache, &key, false) {
                if let Ok(bytes) = read_cached(cache, &paths[index]) {
                    cache::touch(catalogs, &paths[index]);
                    return Ok(bytes);
                }
            }
        }
        if let (Some(_), Some(_)) = (relative, expected_sha256) {
            let idle = AtomicBool::new(false);
            let cancel = active.unwrap_or(&idle);
            let request = if active.is_some() { Request::Active(index) } else { Request::Idle(index) };
            let cache = cache?;
            let (dir, identity): (String, String) = db.query_row(
                "SELECT path,identity FROM roots WHERE id=?1 AND bound=1",
                [root],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let _guard = PREVIEW.lock().map_err(|_| "缩略图任务异常")?;
            if cancel.load(Ordering::Relaxed) {
                return Err("已暂停".into());
            }
            let (_, bytes) = generate(
                catalogs, &cache, Path::new(&dir), &identity, &image, cancel, request,
            )?;
            return bytes.ok_or_else(|| "缩略图未生成".into());
        }
        if relative.is_some() {
            match image.decode_state.as_str() {
                "decode_error" => return Err(DECODE_ERROR.into()),
                "limited" => return Err(DECODE_LIMIT.into()),
                _ => {}
            }
        }
    }
    Err("缩略图未生成或已损坏，请重试生成".into())
}

#[cfg(test)]
#[path = "thumbnail_tests.rs"]
mod tests;
