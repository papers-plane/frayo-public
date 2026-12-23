use crate::catalog::Result;
use rusqlite::{params_from_iter, types::Value, Connection};
use serde::{Deserialize, Serialize};

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Filter {
    since: String,
    until: String,
    make: String,
    model: String,
    lens: String,
    format: String,
    min_width: Option<i64>,
    min_height: Option<i64>,
    max_width: Option<i64>,
    max_height: Option<i64>,
    stars: Option<i64>,
    flag: String,
    tag: String,
    topic: String,
    gps: Option<bool>,
    complete: Option<bool>,
    bounds: Option<[f64; 4]>,
    place: Option<[f64; 4]>,
    day: String,
}

struct Conditions {
    sql: String,
    args: Vec<Value>,
}
impl Conditions {
    fn add(&mut self, clause: &str, value: impl Into<Value>) {
        self.sql.push_str(" AND ");
        self.sql.push_str(clause);
        self.args.push(value.into());
    }
}

impl Filter {
    fn conditions(&self) -> Result<Conditions> {
        let mut q = Conditions {
            sql: " FROM discovery d WHERE 1".into(),
            args: vec![],
        };
        for (clause, value) in [
            ("substr(moment,1,10)>=?", &self.since),
            ("substr(moment,1,10)<=?", &self.until),
            ("instr(lower(camera_make),lower(?))>0", &self.make),
            ("instr(lower(camera_model),lower(?))>0", &self.model),
            ("instr(lower(lens_model),lower(?))>0", &self.lens),
            (
                "replace(upper(format),'JPEG','JPG')=replace(upper(?),'JPEG','JPG')",
                &self.format,
            ),
            ("flag=?", &self.flag),
            (
                "EXISTS(SELECT 1 FROM json_each(d.tags) WHERE value=?)",
                &self.tag,
            ),
            (
                "EXISTS(SELECT 1 FROM memberships m WHERE m.sha=d.sha AND m.topic=?)",
                &self.topic,
            ),
            ("substr(moment,1,10)=?", &self.day),
        ] {
            if !value.is_empty() {
                q.add(clause, value.clone());
            }
        }
        for (clause, value) in [
            ("width>=?", self.min_width),
            ("width<=?", self.max_width),
            ("height>=?", self.min_height),
            ("height<=?", self.max_height),
            ("stars=?", self.stars),
        ] {
            if let Some(n) = value {
                q.add(clause, n);
            }
        }
        if let Some(gps) = self.gps {
            q.add("(latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180 AND latitude IS NOT NULL AND longitude IS NOT NULL)=?",i64::from(gps));
        }
        if let Some(complete) = self.complete {
            q.add("coalesce(complete,0)=?", i64::from(complete));
        }
        for [west, south, east, north] in [self.bounds, self.place].into_iter().flatten() {
            if !(west >= -180.
                && west < east
                && east <= 180.
                && south >= -90.
                && south < north
                && north <= 90.)
            {
                return Err("无效的地图范围".into());
            }
            if [west, south, east, north] == [-180., -90., 180., 90.] {
                // A world view has no spatial selectivity. Keep the scan in catalog order
                // instead of doing a random photo/review lookup for every latitude.
                q.sql.push_str(
                    " AND +latitude BETWEEN -90 AND 90 AND +longitude BETWEEN -180 AND 180",
                );
                continue;
            }
            q.add("longitude>=?", west);
            q.add(
                if east == 180. {
                    "longitude<=?"
                } else {
                    "longitude<?"
                },
                east,
            );
            q.add("latitude>=?", south);
            q.add(
                if north == 90. {
                    "latitude<=?"
                } else {
                    "latitude<?"
                },
                north,
            );
        }
        Ok(q)
    }

    pub fn choose(&self, db: &Connection, all: bool, keys: &[String]) -> Result<usize> {
        self.authorize(db)?;
        let mut q = self.conditions()?;
        if !all {
            q.add(
                "sha IN (SELECT unhex(value) FROM json_each(?))",
                serde_json::to_string(keys)?,
            );
        }
        Ok(db.execute(
            &format!(
                "INSERT OR IGNORE INTO chosen SELECT sha {} AND sha IS NOT NULL",
                q.sql
            ),
            params_from_iter(q.args),
        )?)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(untagged)]
pub enum OrderValue {
    N(i64),
    S(String),
}
impl From<OrderValue> for Value {
    fn from(v: OrderValue) -> Self {
        match v {
            OrderValue::N(n) => n.into(),
            OrderValue::S(s) => s.into(),
        }
    }
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Cursor {
    missing: i64,
    value: OrderValue,
    root: i64,
    path: String,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Photo {
    root_id: i64,
    path: String,
    sha: Option<String>,
    moment: Option<String>,
    time_source: String,
    stars: i64,
    pub cursor: Cursor,
}
pub fn page(
    db: &Connection,
    f: &Filter,
    sort: &str,
    desc: bool,
    after: Option<Cursor>,
) -> Result<Vec<Photo>> {
    let (field, text) = match sort {
        "capture" => ("moment", true),
        "import" => ("imported", false),
        "name" => ("filename COLLATE NOCASE", true),
        "size" => ("size", false),
        "pixels" => ("width*height", false),
        "stars" => ("stars", false),
        "modified" => ("modified", false),
        _ => return Err("未知排序".into()),
    };
    let mut q = f.conditions()?;
    let missing = format!("(({field}) IS NULL)");
    let key = format!(
        "coalesce({field},{}){}",
        if text { "''" } else { "0" },
        if sort == "name" {
            " COLLATE NOCASE"
        } else {
            ""
        }
    );
    if let Some(c) = after {
        let op = if desc { "<" } else { ">" };
        q.sql+=&format!(" AND ({missing}>? OR ({missing}=? AND ({key}{op}? OR ({key}=? AND (root_id,path)>(?,?)))))");
        q.args.extend([
            c.missing.into(),
            c.missing.into(),
            c.value.clone().into(),
            c.value.into(),
            c.root.into(),
            c.path.into(),
        ]);
    }
    let sql=format!("SELECT root_id,path,CASE WHEN sha IS NOT NULL THEN lower(hex(sha)) END,moment,
        CASE WHEN capture_local IS NOT NULL THEN 'EXIF' WHEN modified IS NOT NULL THEN '文件修改时间' ELSE '时间未知' END,
        stars,{missing},{key} {} ORDER BY {missing},{key} {},root_id,path LIMIT 65",q.sql,if desc{"DESC"}else{"ASC"});
    let mut stmt = db.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(q.args), |r| {
        let root = r.get(0)?;
        let path: String = r.get(1)?;
        Ok(Photo {
            root_id: root,
            path: path.clone(),
            sha: r.get(2)?,
            moment: r.get(3)?,
            time_source: r.get(4)?,
            stars: r.get(5)?,
            cursor: Cursor {
                root,
                path,
                missing: r.get(6)?,
                value: if text {
                    OrderValue::S(r.get(7)?)
                } else {
                    OrderValue::N(r.get(7)?)
                },
            },
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Serialize)]
pub struct Dates {
    groups: Vec<(String, i64)>,
    previous: Option<String>,
    next: Option<String>,
}
pub fn dates(db: &Connection, f: &Filter, prefix: &str, day: &str) -> Result<Dates> {
    let width = match prefix.len() {
        0 => 4,
        4 => 7,
        7 => 10,
        _ => return Err("无效的日期层级".into()),
    };
    let mut q = f.conditions()?;
    if !prefix.is_empty() {
        q.add("moment LIKE ?", format!("{prefix}-%"));
    }
    let sql = format!(
        "SELECT substr(moment,1,{width}),count(*) {} AND moment IS NOT NULL GROUP BY 1 ORDER BY 1",
        q.sql
    );
    let mut stmt = db.prepare(&sql)?;
    let groups = stmt
        .query_map(params_from_iter(q.args), |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let (previous, next) = if day.is_empty() {
        (None, None)
    } else {
        let q = f.conditions()?;
        let sql = format!(
            "SELECT max(CASE WHEN substr(moment,1,10)<? THEN substr(moment,1,10) END),
            min(CASE WHEN substr(moment,1,10)>? THEN substr(moment,1,10) END) {}",
            q.sql
        );
        let args = [Value::from(day.to_owned()), Value::from(day.to_owned())]
            .into_iter()
            .chain(q.args);
        db.query_row(&sql, params_from_iter(args), |r| Ok((r.get(0)?, r.get(1)?)))?
    };
    Ok(Dates {
        groups,
        previous,
        next,
    })
}

#[derive(Serialize)]
pub struct Cell {
    x: i64,
    y: i64,
    count: i64,
}
pub fn cells(db: &Connection, f: &Filter, level: u32, enabled: bool) -> Result<Vec<Cell>> {
    if !enabled {
        return Err("请先启用此图库的本地地图".into());
    }
    if level > 8 || f.bounds.is_none() {
        return Err("无效的地图视野".into());
    }
    let q = f.conditions()?;
    let nx = 16_i64 << level;
    let ny = nx / 2;
    if let Some([w, s, e, n]) = f.bounds {
        if (e - w) * (nx as f64) > 5760.01 || (n - s) * (ny as f64) > 1440.01 {
            return Err("地图视野与缩放级别不匹配".into());
        }
    }
    let sql = format!(
        "SELECT min({nx}-1,CAST((longitude+180)*{nx}/360 AS INTEGER)),
        min({ny}-1,CAST((latitude+90)*{ny}/180 AS INTEGER)),count(*) {} GROUP BY 1,2 ORDER BY 1,2",
        q.sql
    );
    let mut stmt = db.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(q.args), |r| {
        Ok(Cell {
            x: r.get(0)?,
            y: r.get(1)?,
            count: r.get(2)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    Page {
        filter: Filter,
        sort: String,
        desc: bool,
        after: Option<Cursor>,
    },
    Dates {
        filter: Filter,
        prefix: String,
        day: String,
    },
    Cells {
        filter: Filter,
        level: u32,
    },
    Privacy,
    SetPrivacy {
        enabled: bool,
    },
}
fn privacy(db: &Connection) -> Result<bool> {
    Ok(db.query_row(
        "SELECT enabled FROM map_preferences WHERE singleton=1",
        [],
        |r| r.get(0),
    )?)
}
impl Filter {
    fn authorize(&self, db: &Connection) -> Result<()> {
        if (self.bounds.is_some() || self.place.is_some()) && !privacy(db)? {
            return Err("请在地点地图中启用本图库地点".into());
        }
        Ok(())
    }
}
pub fn query(
    db: &mut Connection,
    library: &str,
    revision: &str,
    request: Request,
) -> Result<serde_json::Value> {
    let tx = db.transaction()?;
    crate::workflow::check_revision(&tx, library, revision)?;
    let result = match request {
        Request::Page {
            filter,
            sort,
            desc,
            after,
        } => {
            filter.authorize(&tx)?;
            serde_json::to_value(page(&tx, &filter, &sort, desc, after)?)?
        }
        Request::Dates {
            filter,
            prefix,
            day,
        } => {
            filter.authorize(&tx)?;
            serde_json::to_value(dates(&tx, &filter, &prefix, &day)?)?
        }
        Request::Cells { filter, level } => {
            serde_json::to_value(cells(&tx, &filter, level, privacy(&tx)?)?)?
        }
        Request::Privacy => privacy(&tx)?.into(),
        Request::SetPrivacy { enabled } => {
            tx.execute(
                "UPDATE map_preferences SET enabled=?1 WHERE singleton=1",
                [enabled],
            )?;
            enabled.into()
        }
    };
    tx.commit()?;
    Ok(result)
}

#[cfg(test)]
#[path = "discovery_tests.rs"]
mod tests;
