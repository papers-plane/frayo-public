use crate::digests;
use chrono::{FixedOffset, NaiveDateTime};
use exif::{Exif, In, Tag, Value};
use image::{DynamicImage, ImageDecoder, ImageError, ImageFormat, ImageReader, Limits};
use std::{
    fs::File,
    io::{self, BufReader, Seek, SeekFrom},
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Default)]
pub struct ExifFields {
    pub orientation: Option<u32>,
    pub capture_local: Option<String>,
    pub capture_offset: Option<String>,
    pub capture_utc: Option<i64>,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub lens_model: Option<String>,
    pub focal_mm: Option<f64>,
    pub aperture: Option<f64>,
    pub exposure_s: Option<f64>,
    pub iso: Option<u32>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

pub struct Analysis {
    pub width: u32,
    pub height: u32,
    pub fields: ExifFields,
    pub exif_state: &'static str,
    pub sha256: [u8; 32],
    pub perceptual: Option<i64>,
    pub perceptual_state: &'static str,
}

const MAX_PIXELS: u64 = 32_000_000;
const MAX_DECODE_BYTES: u64 = 160 * 1024 * 1024;

pub fn inspect(
    file: &mut File,
    format: ImageFormat,
    cancel: &AtomicBool,
) -> io::Result<Option<Analysis>> {
    let mut reader = ImageReader::new(BufReader::new(&mut *file)).with_guessed_format()?;
    if reader.format() != Some(format) {
        return Ok(None);
    }
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    reader.limits(limits);
    let mut decoder = match reader.into_decoder() {
        Ok(decoder) => decoder,
        Err(ImageError::IoError(err))
            if !matches!(
                err.kind(),
                io::ErrorKind::UnexpectedEof | io::ErrorKind::InvalidData
            ) =>
        {
            return Err(err)
        }
        Err(_) => return Ok(None),
    };
    let (width, height) = decoder.dimensions();
    if width == 0 || height == 0 {
        return Ok(None);
    }
    let (fields, exif_state) = match decoder.exif_metadata() {
        Ok(Some(mut bytes)) => {
            if bytes.starts_with(b"Exif\0\0") {
                bytes.drain(..6);
            }
            read_exif(bytes)
        }
        Ok(None) => (ExifFields::default(), "missing"),
        Err(_) => (ExifFields::default(), "damaged"),
    };
    if cancel.load(Ordering::Relaxed) {
        return Err(io::Error::from(io::ErrorKind::Interrupted));
    }
    let (perceptual, perceptual_state) = if u64::from(width) * u64::from(height) > MAX_PIXELS
        || decoder.total_bytes() > MAX_DECODE_BYTES
    {
        drop(decoder);
        (None, "limited")
    } else {
        match DynamicImage::from_decoder(decoder) {
            Ok(image) => (
                Some(digests::perceptual(image, fields.orientation)),
                "available",
            ),
            Err(_) => (None, "decode_error"),
        }
    };
    file.seek(SeekFrom::Start(0))?;
    let sha256 = digests::sha256(file, cancel)?;
    Ok(Some(Analysis {
        width,
        height,
        fields,
        exif_state,
        sha256,
        perceptual,
        perceptual_state,
    }))
}

fn read_exif(bytes: Vec<u8>) -> (ExifFields, &'static str) {
    match exif::Reader::new().continue_on_error(true).read_raw(bytes) {
        Ok(data) => (extract(&data), "available"),
        Err(exif::Error::PartialResult(partial)) => {
            let (data, _) = partial.into_inner();
            (extract(&data), "damaged")
        }
        Err(_) => (ExifFields::default(), "damaged"),
    }
}

fn extract(data: &Exif) -> ExifFields {
    let mut fields = ExifFields {
        orientation: integer(data, Tag::Orientation).filter(|n| (1..=8).contains(n)),
        camera_make: ascii(data, Tag::Make),
        camera_model: ascii(data, Tag::Model),
        lens_model: ascii(data, Tag::LensModel),
        focal_mm: rational(data, Tag::FocalLength),
        aperture: rational(data, Tag::FNumber),
        exposure_s: rational(data, Tag::ExposureTime),
        iso: integer(data, Tag::PhotographicSensitivity).filter(|n| *n > 0),
        latitude: coordinate(data, Tag::GPSLatitude, Tag::GPSLatitudeRef, "N", "S", 90.0),
        longitude: coordinate(
            data,
            Tag::GPSLongitude,
            Tag::GPSLongitudeRef,
            "E",
            "W",
            180.0,
        ),
        ..Default::default()
    };
    if let Some(time) = ascii(data, Tag::DateTimeOriginal)
        .and_then(|s| NaiveDateTime::parse_from_str(&s, "%Y:%m:%d %H:%M:%S").ok())
    {
        fields.capture_local = Some(time.format("%Y-%m-%dT%H:%M:%S").to_string());
        if let Some(text) = ascii(data, Tag::OffsetTimeOriginal) {
            if let Some(offset) = offset(&text) {
                fields.capture_offset = Some(text);
                fields.capture_utc = time
                    .and_local_timezone(offset)
                    .single()
                    .map(|value| value.timestamp());
            }
        }
    }
    fields
}

fn offset(text: &str) -> Option<FixedOffset> {
    let bytes = text.as_bytes();
    if bytes.len() != 6
        || !matches!(bytes[0], b'+' | b'-')
        || bytes[3] != b':'
        || ![bytes[1], bytes[2], bytes[4], bytes[5]]
            .iter()
            .all(u8::is_ascii_digit)
    {
        return None;
    }
    let hours = i32::from((bytes[1] - b'0') * 10 + bytes[2] - b'0');
    let minutes = i32::from((bytes[4] - b'0') * 10 + bytes[5] - b'0');
    if hours > 23 || minutes > 59 {
        return None;
    }
    let seconds = hours * 3600 + minutes * 60;
    FixedOffset::east_opt(if bytes[0] == b'-' { -seconds } else { seconds })
}

fn field(data: &Exif, tag: Tag) -> Option<&Value> {
    data.get_field(tag, In::PRIMARY).map(|field| &field.value)
}

fn ascii(data: &Exif, tag: Tag) -> Option<String> {
    let Value::Ascii(values) = field(data, tag)? else {
        return None;
    };
    let bytes = values.first()?;
    let text = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]);
    let normalized: String = text
        .trim_matches(|c: char| c.is_whitespace() || c.is_control())
        .chars()
        .filter(|c| !c.is_control())
        .collect();
    (!normalized.is_empty()).then_some(normalized)
}

fn integer(data: &Exif, tag: Tag) -> Option<u32> {
    field(data, tag)?.get_uint(0)
}

fn decimal(value: &exif::Rational) -> Option<f64> {
    (value.denom != 0).then(|| value.to_f64())
}

fn rational(data: &Exif, tag: Tag) -> Option<f64> {
    let Value::Rational(values) = field(data, tag)? else {
        return None;
    };
    decimal(values.first()?).filter(|&value| value > 0.0)
}

fn coordinate(
    data: &Exif,
    tag: Tag,
    reference: Tag,
    positive: &str,
    negative: &str,
    limit: f64,
) -> Option<f64> {
    let Value::Rational(values) = field(data, tag)? else {
        return None;
    };
    let [degrees, minutes, seconds] = values.as_slice() else {
        return None;
    };
    let (degrees, minutes, seconds) = (decimal(degrees)?, decimal(minutes)?, decimal(seconds)?);
    if minutes >= 60.0 || seconds >= 60.0 {
        return None;
    }
    let value = degrees + minutes / 60.0 + seconds / 3600.0;
    if value > limit {
        return None;
    }
    let direction = ascii(data, reference)?;
    if direction.eq_ignore_ascii_case(positive) {
        Some(value)
    } else if direction.eq_ignore_ascii_case(negative) {
        Some(-value)
    } else {
        None
    }
}

#[cfg(test)]
#[path = "metadata_tests.rs"]
mod tests;
