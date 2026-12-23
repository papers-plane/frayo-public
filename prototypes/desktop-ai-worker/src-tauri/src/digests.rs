use image::{imageops::FilterType, metadata::Orientation, DynamicImage};
use sha2::{Digest, Sha256};
use std::{
    f64::consts::PI,
    io::{self, Read},
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
};

pub fn sha256(input: &mut impl Read, cancel: &AtomicBool) -> io::Result<[u8; 32]> {
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(io::Error::from(io::ErrorKind::Interrupted));
        }
        let n = input.read(&mut buffer)?;
        if n == 0 {
            return Ok(digest.finalize().into());
        }
        digest.update(&buffer[..n]);
    }
}

pub const PERCEPTUAL_VERSION: i64 = 1;
pub const DISTANCE_LIMIT: u32 = 8;
const SIZE: usize = 32;
const FREQUENCIES: usize = 8;
static BASIS: OnceLock<[[f64; SIZE]; FREQUENCIES]> = OnceLock::new();

pub fn perceptual(image: DynamicImage, orientation: Option<u32>) -> i64 {
    let mut reduced = image.resize_exact(SIZE as u32, SIZE as u32, FilterType::Triangle);
    if let Some(orientation) = orientation.and_then(|n| Orientation::from_exif(n as u8)) {
        reduced.apply_orientation(orientation);
    }
    let gray = reduced.to_luma8();
    let basis = BASIS.get_or_init(|| {
        std::array::from_fn(|k| {
            std::array::from_fn(|x| (PI * (2 * x + 1) as f64 * k as f64 / (2 * SIZE) as f64).cos())
        })
    });
    let rows: [[f64; FREQUENCIES]; SIZE] = std::array::from_fn(|y| {
        std::array::from_fn(|k| {
            gray.as_raw()[y * SIZE..(y + 1) * SIZE]
                .iter()
                .zip(&basis[k])
                .map(|(&pixel, weight)| f64::from(pixel) * weight)
                .sum()
        })
    });
    let coefficients: [f64; 64] = std::array::from_fn(|i| {
        let (v, u) = (i / FREQUENCIES, i % FREQUENCIES);
        rows.iter()
            .zip(&basis[v])
            .map(|(row, weight)| row[u] * weight)
            .sum()
    });
    let mut ac = coefficients[1..].to_vec();
    ac.sort_by(f64::total_cmp);
    let median = ac[ac.len() / 2];
    coefficients
        .iter()
        .enumerate()
        .skip(1)
        .fold(0i64, |hash, (i, value)| {
            // Quantize tiny floating-point noise near zero so uniform images hash consistently.
            hash | (i64::from(*value > median + 0.001) << i)
        })
}
