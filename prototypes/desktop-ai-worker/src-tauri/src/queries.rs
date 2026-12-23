use crate::{
    catalog::Result,
    digests::{DISTANCE_LIMIT, PERCEPTUAL_VERSION},
};
use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};

const GROUPS: u32 = 16;
const MEMBERS: usize = 24;
const PHOTO_COLUMNS: &str = "p.root_id,r.path,p.path,r.status='offline'";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GroupMode {
    Exact,
    Similar,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PhotoPath {
    root_id: i64,
    source: String,
    path: String,
    offline: bool,
}

impl PhotoPath {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            root_id: row.get(0)?,
            source: row.get(1)?,
            path: row.get(2)?,
            offline: row.get(3)?,
        })
    }

    fn key(&self) -> (i64, &str) {
        (self.root_id, &self.path)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    photo: PhotoPath,
    distance: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    anchor: PhotoPath,
    members: Vec<Member>,
    count: usize,
}

impl Group {
    fn add(&mut self, photo: PhotoPath, distance: u32) {
        self.count += 1;
        let index = self
            .members
            .partition_point(|member| member.distance.unwrap_or(0) <= distance);
        if index < MEMBERS {
            self.members.insert(
                index,
                Member {
                    photo,
                    distance: Some(distance),
                },
            );
            self.members.truncate(MEMBERS);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    groups: Vec<Group>,
    next_offset: Option<u32>,
}

pub fn groups(db: &mut Connection, mode: GroupMode, offset: u32) -> Result<Page> {
    let tx = db.transaction()?;
    let page = match mode {
        GroupMode::Exact => exact_groups(&tx, offset)?,
        GroupMode::Similar => similar_groups(&tx, offset)?,
    };
    tx.commit()?;
    Ok(page)
}

fn exact_groups(db: &Connection, offset: u32) -> Result<Page> {
    let mut groups = db.prepare(
        "SELECT a.sha256,count(*) FROM photos p JOIN roots r ON r.id=p.root_id
         JOIN analysis a ON a.id=p.analysis_id WHERE p.state='valid' AND r.bound=1 AND a.sha256 IS NOT NULL
         GROUP BY a.sha256 HAVING count(*)>1 ORDER BY a.sha256 LIMIT ?1 OFFSET ?2",
    )?;
    let hashes = groups
        .query_map(params![GROUPS + 1, offset], |row| {
            Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, i64>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let next_offset = (hashes.len() > GROUPS as usize).then(|| offset.saturating_add(GROUPS));
    let sql = format!(
        "SELECT {PHOTO_COLUMNS} FROM photos p JOIN roots r ON r.id=p.root_id
         JOIN analysis a ON a.id=p.analysis_id WHERE p.state='valid' AND r.bound=1 AND a.sha256=?1
         ORDER BY p.root_id,p.path LIMIT ?2"
    );
    let mut photos = db.prepare(&sql)?;
    let mut output = Vec::new();
    for (hash, count) in hashes.into_iter().take(GROUPS as usize) {
        let paths = photos
            .query_map(params![hash, (MEMBERS + 1) as i64], PhotoPath::read)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut paths = paths.into_iter();
        if let Some(anchor) = paths.next() {
            output.push(Group {
                anchor,
                members: paths
                    .map(|photo| Member {
                        photo,
                        distance: None,
                    })
                    .collect(),
                count: usize::try_from(count - 1)?,
            });
        }
    }
    Ok(Page {
        groups: output,
        next_offset,
    })
}

struct Sample {
    photo: PhotoPath,
    hash: i64,
}

impl Sample {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            photo: PhotoPath::read(row)?,
            hash: row.get(4)?,
        })
    }
}

fn similar_groups(db: &Connection, offset: u32) -> Result<Page> {
    // Compare a single representative of each exact digest. Each pair is assigned to its
    // earlier representative; groups do not merge through a transitive match.
    let sql = "WITH ranked AS (
        SELECT p.root_id,r.path AS source_path,p.path AS relative_path,r.status='offline' AS offline,a.perceptual,
            row_number() OVER(PARTITION BY a.sha256 ORDER BY p.root_id,p.path) AS occurrence
        FROM photos p JOIN roots r ON r.id=p.root_id JOIN analysis a ON a.id=p.analysis_id
        WHERE r.bound=1 AND p.state='valid' AND a.perceptual_version=?1 AND a.perceptual IS NOT NULL AND a.sha256 IS NOT NULL
    ) SELECT root_id,source_path,relative_path,offline,perceptual FROM ranked WHERE occurrence=1 ORDER BY root_id,relative_path";
    let anchors_sql = format!("{sql} LIMIT ?2 OFFSET ?3");
    let mut query = db.prepare(&anchors_sql)?;
    let anchors = query
        .query_map(
            params![PERCEPTUAL_VERSION, GROUPS + 1, offset],
            Sample::read,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let next_offset = (anchors.len() > GROUPS as usize).then(|| offset.saturating_add(GROUPS));
    let mut anchors: Vec<_> = anchors
        .into_iter()
        .take(GROUPS as usize)
        .map(|sample| {
            (
                sample.hash,
                Group {
                    anchor: sample.photo,
                    members: Vec::new(),
                    count: 0,
                },
            )
        })
        .collect();
    if !anchors.is_empty() {
        let tail_sql = format!("{sql} LIMIT -1 OFFSET ?2");
        let mut query = db.prepare(&tail_sql)?;
        let candidates = query.query_map(
            params![PERCEPTUAL_VERSION, offset.saturating_add(1)],
            Sample::read,
        )?;
        for sample in candidates {
            let sample = sample?;
            for (hash, group) in &mut anchors {
                let distance = (*hash ^ sample.hash).count_ones();
                if group.anchor.key() < sample.photo.key() && distance <= DISTANCE_LIMIT {
                    group.add(sample.photo.clone(), distance);
                }
            }
        }
    }
    Ok(Page {
        groups: anchors
            .into_iter()
            .map(|(_, group)| group)
            .filter(|g| g.count != 0)
            .collect(),
        next_offset,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoMetadata {
    photo: PhotoPath,
    format: Option<String>,
    bytes: Option<i64>,
    width: Option<i64>,
    height: Option<i64>,
    orientation: Option<i64>,
    capture_local: Option<String>,
    capture_offset: Option<String>,
    camera_make: Option<String>,
    camera_model: Option<String>,
    lens_model: Option<String>,
    focal_mm: Option<f64>,
    aperture: Option<f64>,
    exposure_s: Option<f64>,
    iso: Option<i64>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    exif_state: Option<String>,
    perceptual_state: Option<String>,
}

const METADATA_COLUMNS: &str = "p.format,p.size,a.width,a.height,a.orientation,
        a.capture_local,a.capture_offset,a.camera_make,a.camera_model,a.lens_model,a.focal_mm,
        a.aperture,a.exposure_s,a.iso,a.latitude,a.longitude,a.exif_state,a.perceptual_state";
const METADATA_FROM: &str = "FROM photos p JOIN roots r ON r.id=p.root_id
        LEFT JOIN analysis a ON a.id=p.analysis_id WHERE p.state='valid' AND r.bound=1";

impl PhotoMetadata {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            photo: PhotoPath::read(row)?,
            format: row.get(4)?,
            bytes: row.get(5)?,
            width: row.get(6)?,
            height: row.get(7)?,
            orientation: row.get(8)?,
            capture_local: row.get(9)?,
            capture_offset: row.get(10)?,
            camera_make: row.get(11)?,
            camera_model: row.get(12)?,
            lens_model: row.get(13)?,
            focal_mm: row.get(14)?,
            aperture: row.get(15)?,
            exposure_s: row.get(16)?,
            iso: row.get(17)?,
            latitude: row.get(18)?,
            longitude: row.get(19)?,
            exif_state: row.get(20)?,
            perceptual_state: row.get(21)?,
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoDetail {
    #[serde(flatten)]
    metadata: PhotoMetadata,
    file_path: String,
    sha256: Option<String>,
}

pub fn detail(db: &Connection, root: i64, relative: &str) -> Result<PhotoDetail> {
    let sql = format!(
        "SELECT {PHOTO_COLUMNS},{METADATA_COLUMNS},NULLIF(lower(hex(a.sha256)),'')
         {METADATA_FROM} AND p.root_id=?1 AND p.path=?2"
    );
    db.query_row(&sql, params![root, relative], |row| {
        let metadata = PhotoMetadata::read(row)?;
        let file_path = std::path::Path::new(&metadata.photo.source)
            .join(&metadata.photo.path)
            .to_string_lossy()
            .into_owned();
        Ok(PhotoDetail {
            metadata,
            file_path,
            sha256: row.get(22)?,
        })
    })
    .map_err(|error| match error {
        rusqlite::Error::QueryReturnedNoRows => "此照片已不在当前图库".into(),
        other => other.into(),
    })
}

pub fn metadata(db: &Connection, term: &str) -> Result<Vec<PhotoMetadata>> {
    let term = term.trim();
    if term.is_empty() || term.len() > 1024 {
        return Err("请输入有效的文件名或相对路径".into());
    }
    let sql = format!(
        "SELECT {PHOTO_COLUMNS},{METADATA_COLUMNS} {METADATA_FROM}
         AND instr(lower(p.path),lower(?1))>0 ORDER BY p.path LIMIT 25"
    );
    Ok(db
        .prepare(&sql)?
        .query_map([term], PhotoMetadata::read)?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

#[cfg(test)]
#[path = "query_tests.rs"]
mod tests;
