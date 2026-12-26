use super::*;
use std::collections::BTreeMap;

pub(super) const SCHEMA: &str = include_str!("../migrations/ai-classification-v1.sql");
const TAXONOMY: &str = include_str!("taxonomy.json");
const VERSION: &str = "photo-1";
type Scores = BTreeMap<String, f32>;

// The outer 1/8 on each side is a background proxy, not subject segmentation.
pub(super) fn tones(rgb: &[u8]) -> Vec<&'static str> {
    let mut rim = [0usize; 3];
    let (mut red, mut blue, mut spread) = (0i32, 0i32, 0i32);
    for (i, p) in rgb.chunks_exact(3).enumerate() {
        red += p[0] as i32;
        blue += p[2] as i32;
        spread += (*p.iter().max().unwrap() - *p.iter().min().unwrap()) as i32;
        if !(28..196).contains(&(i % 224)) || !(28..196).contains(&(i / 224)) {
            let y = (54 * p[0] as usize + 183 * p[1] as usize + 19 * p[2] as usize) / 256;
            rim[if y < 65 {
                0
            } else if y > 192 {
                2
            } else {
                1
            }] += 1;
        }
    }
    let n = 224 * 224;
    let mut tags = vec![if spread < 6 * n {
        "黑白"
    } else if red - blue > 18 * n {
        "暖色"
    } else if blue - red > 18 * n {
        "冷色"
    } else {
        "中性"
    }];
    let total: usize = rim.iter().sum();
    if rim[0] * 4 > total * 3 {
        tags.push("暗色背景")
    }
    if rim[2] * 4 > total * 3 {
        tags.push("浅色背景")
    }
    tags
}

fn candidates(scores: &Scores) -> Vec<String> {
    let mut ranked: Vec<_> = scores.iter().filter(|(_, s)| **s >= 0.040).collect();
    ranked.sort_by(|a, b| b.1.total_cmp(a.1));
    let mut tags: Vec<_> = ranked
        .iter()
        .take(3)
        .filter(|(_, s)| ranked[0].1 - **s <= 0.012)
        .map(|(k, _)| (*k).clone())
        .collect();
    if tags.iter().any(|s| s == "机甲" || s == "手办") && !tags.iter().any(|s| s == "模型摄影")
    {
        tags.push("模型摄影".into())
    }
    if tags.is_empty() {
        tags.push("未确定".into())
    }
    tags
}

const LIVE:&str="SELECT v.sha,v.vector FROM semantic_vectors v WHERE v.space=?1
 AND EXISTS(SELECT 1 FROM semantic_assets a WHERE a.sha=v.sha)
 AND NOT EXISTS(SELECT 1 FROM ai_suggestions_v1 s WHERE s.sha=v.sha AND s.space=v.space AND s.revision=?2)";

pub(super) fn refresh_scores(db: &mut Connection, worker: &Supervisor,
    requested_only: bool, running: impl Fn() -> bool) -> Result<()> {
    // Index jobs must stay inside the selection that the user approved.
    let live = if requested_only {
        format!("{LIVE} AND EXISTS(SELECT 1 FROM requested r WHERE r.sha=v.sha)")
    } else { LIVE.to_owned() };
    if !db
        .prepare(&format!("{live} LIMIT 1"))?
        .exists(params![SPACE, VERSION])?
    {
        return Ok(());
    }
    // Do not hold a transaction during model loading or text encoding.
    let mut prompts = Vec::new();
    for (label, text) in serde_json::from_str::<BTreeMap<String, String>>(TAXONOMY)? {
        if !running() { return Ok(()); }
        let output = rpc(
            worker,
            json!({"action":"text","text":text,"translate":false}),
        )?;
        prompts.push((label, vector(&vectors(&output, 1)?[0])?));
    }
    let mut cursor = Vec::<u8>::new();
    while running() {
        let mut batch = Vec::new();
        {
            let mut stmt = db.prepare(&format!("{live} AND v.sha>?3 ORDER BY v.sha LIMIT 128"))?;
            let mut rows = stmt.query(params![SPACE, VERSION, cursor])?;
            while let Some(row) = rows.next()? {
                let image = vector(&row.get::<_, Vec<u8>>(1)?)?;
                let scores: Scores = prompts
                    .iter()
                    .map(|(label, t)| {
                        (label.clone(), image.iter().zip(t).map(|(a, b)| a * b).sum())
                    })
                    .collect();
                cursor = row.get(0)?;
                batch.push((cursor.clone(), serde_json::to_string(&scores)?));
            }
        }
        if batch.is_empty() {
            break;
        }
        let tx = db.transaction()?;
        {
            let mut insert=tx.prepare("INSERT OR IGNORE INTO ai_suggestions_v1 SELECT ?1,?2,?3,?4,unixepoch() WHERE EXISTS(SELECT 1 FROM semantic_vectors WHERE sha=?3 AND space=?1)")?;
            for (sha, raw) in batch {
                insert.execute(params![SPACE, VERSION, sha, raw])?;
            }
        }
        tx.commit()?;
    }
    Ok(())
}

pub fn read(db: &mut Connection, worker: &Supervisor, refresh: bool) -> Result<Value> {
    db.execute_batch(SCHEMA)?;
    if refresh {
        refresh_scores(db, worker, false, || true)?;
    }
    let mut items = serde_json::Map::new();
    let mut stmt = db.prepare(
        "SELECT lower(hex(v.sha)),s.scores,t.tags FROM semantic_vectors v
        LEFT JOIN ai_suggestions_v1 s ON s.space=v.space AND s.sha=v.sha AND s.revision=?2
        LEFT JOIN ai_tone_v1 t ON t.sha=v.sha
        WHERE v.space=?1 AND EXISTS(SELECT 1 FROM semantic_assets a WHERE a.sha=v.sha)",
    )?;
    let mut rows = stmt.query(params![SPACE, VERSION])?;
    while let Some(row) = rows.next()? {
        let scores: Scores = serde_json::from_str(
            &row.get::<_, Option<String>>(1)?
                .unwrap_or_else(|| "{}".to_string()),
        )?;
        let mut tags = if scores.is_empty() {
            vec![]
        } else {
            candidates(&scores)
        };
        if let Some(tone) = row.get::<_, Option<String>>(2)? {
            tags.extend(tone.split(',').map(str::to_owned))
        }
        items.insert(row.get(0)?, json!({"tags":tags,"scores":scores}));
    }
    Ok(json!({"version":VERSION,"space":SPACE,"items":items}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn threshold_and_multilabel() {
        assert_eq!(
            candidates(&Scores::from([("动物".into(), 0.01)])),
            ["未确定"]
        );
        assert_eq!(
            candidates(&Scores::from([
                ("机甲".into(), 0.12),
                ("玩具".into(), 0.11),
                ("植物".into(), 0.08)
            ])),
            ["机甲", "玩具", "模型摄影"]
        );
        assert_eq!(tones(&[0, 0, 255].repeat(224 * 224)), ["冷色", "暗色背景"]);
        assert_eq!(tones(&vec![255; 224 * 224 * 3]), ["黑白", "浅色背景"]);
    }
    #[test]
    fn only_live_compatible_uncached_rows() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(SCHEMA)?;
        db.execute_batch("CREATE TABLE semantic_vectors(space,sha,vector);CREATE TABLE semantic_assets(sha);INSERT INTO semantic_assets VALUES(x'01'),(x'02')")?;
        db.execute(
            "INSERT INTO semantic_vectors VALUES(?1,x'01',0),('other',x'02',0),(?1,x'03',0)",
            [SPACE],
        )?;
        let mut stmt = db.prepare(LIVE)?;
        assert!(stmt.exists(params![SPACE, VERSION])?);
        db.execute(
            "INSERT INTO ai_suggestions_v1 VALUES(?1,?2,x'01','{}',0)",
            params![SPACE, VERSION],
        )?;
        assert!(!stmt.exists(params![SPACE, VERSION])?);
        assert!(stmt.exists(params![SPACE, "new"])?);
        Ok(())
    }
}
