use crate::catalog::Result;
use rusqlite::{named_params, params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Filter {
    pub space: String,
    root: Option<i64>,
    since: String,
    until: String,
    topic: String,
    flag: String,
    minimum: i64,
    favorites: bool,
    pick_status: String,
    discovery: Option<crate::discovery::Filter>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    sha: String,
    root_id: i64,
    path: String,
    flag: String,
    stars: i64,
    favorite: bool,
    tags: String,
    position: i64,
    note: String,
    topics: String,
    details: String,
}

impl Filter {
    fn source(&self) -> Result<String> {
        let membership = match self.space.as_str() {
            "assets" => "1",
            "inbox" => "v.inbox=1",
            "curated" => "c.sha IS NOT NULL",
            "picks" => "EXISTS(SELECT 1 FROM recommendations rec WHERE rec.sha=v.sha)",
            "drafts" => "EXISTS(SELECT 1 FROM drafts d WHERE d.sha=v.sha)",
            "published" => "EXISTS(SELECT 1 FROM publications pub WHERE pub.sha=v.sha)",
            _ => return Err("未知工作区".into()),
        };
        Ok(format!("FROM review v LEFT JOIN curated c ON c.sha=v.sha
            JOIN analysis a ON a.sha256=v.sha JOIN photos p ON p.analysis_id=a.id
            JOIN roots r ON r.id=p.root_id AND r.bound=1
            WHERE p.state='valid' AND {membership}
            AND (:root IS NULL OR p.root_id=:root)
            AND (:since='' OR a.capture_local>=:since)
            AND (:until='' OR substr(a.capture_local,1,10)<=:until)
            AND (:flag='' OR v.flag=:flag) AND v.stars>=:minimum AND (NOT :favorites OR v.favorite=1)
            AND (:pick='' OR EXISTS(SELECT 1 FROM recommendations rec WHERE rec.sha=v.sha AND rec.status=:pick))
            AND (:topic='' OR EXISTS(SELECT 1 FROM memberships m WHERE m.sha=v.sha AND m.topic=:topic))"))
    }
}

const TOPICS: &str =
    "(SELECT group_concat(m.topic || CASE WHEN t.cover=m.sha THEN ' ★' ELSE '' END, '、')
 FROM memberships m JOIN topics t ON t.name=m.topic WHERE m.sha=v.sha)";
const DRAFTS: &str = "(SELECT group_concat(site||' / '||gallery||' · '||audience||' · GPS '||gps||' · EXIF '||exif,char(10)) FROM drafts WHERE sha=v.sha)";
const PUBLISHED: &str = "(SELECT group_concat(site||' / '||gallery||' · '||version||' · '||audience||' · '||status,char(10)) FROM publications WHERE sha=v.sha)";

pub fn page(db: &Connection, filter: &Filter, after: Option<(i64, String)>) -> Result<Vec<Item>> {
    let order = if filter.space == "curated" {
        "coalesce(c.position,0)"
    } else {
        "0+0"
    };
    let details = match filter.space.as_str() {
        "drafts" => DRAFTS,
        "published" => PUBLISHED,
        "picks" => "(SELECT provider||' · '||reason FROM recommendations WHERE sha=v.sha)",
        _ => "''",
    };
    let sql = format!(
        "SELECT hex(v.sha),p.root_id,p.path,v.flag,v.stars,v.favorite,v.tags,{order},
        coalesce(c.note,''),coalesce({TOPICS},''),coalesce({details},''),
        min(printf('%020d',p.root_id)||p.path) {} AND (:first OR ({order},hex(v.sha))>(:pos,:sha))
        GROUP BY v.sha ORDER BY {order},v.sha LIMIT 65",
        filter.source()?
    );
    let first = after.is_none();
    let (pos, sha) = after.unwrap_or_default();
    let mut stmt = db.prepare(&sql)?;
    let rows = stmt.query_map(
        named_params! {":root":filter.root,":since":filter.since,":until":filter.until,
        ":topic":filter.topic,":pick":filter.pick_status,":flag":filter.flag,":minimum":filter.minimum,":favorites":filter.favorites,":first":first,":pos":pos,":sha":sha},
        |r| {
            Ok(Item {
                sha: r.get(0)?,
                root_id: r.get(1)?,
                path: r.get(2)?,
                flag: r.get(3)?,
                stars: r.get(4)?,
                favorite: r.get(5)?,
                tags: r.get(6)?,
                position: r.get(7)?,
                note: r.get(8)?,
                topics: r.get(9)?,
                details: r.get(10)?,
            })
        },
    )?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Edit {
    pub action: String,
    pub value: String,
    pub keys: Vec<String>,
    pub all: bool,
    origin: String,
    account: String,
    binding: String,
    site: String,
    gallery: String,
    audience: String,
    gps: String,
    exif: String,
}

pub fn edit(
    db: &mut Connection,
    filter: &Filter,
    e: &Edit,
    expected: Option<(&str, &str)>,
) -> Result<usize> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some((library, revision)) = expected {
        check_revision(&tx, library, revision)?;
    }
    if e.action == "undo" {
        let n=tx.execute("UPDATE review AS v SET (inbox,flag,stars,favorite,tags)=(SELECT inbox,flag,stars,favorite,tags
            FROM undo_review u WHERE u.sha=v.sha AND batch=(SELECT max(batch) FROM undo_review))
            WHERE sha IN (SELECT sha FROM undo_review WHERE batch=(SELECT max(batch) FROM undo_review))",[])?;
        tx.execute(
            "DELETE FROM undo_review WHERE batch=(SELECT max(batch) FROM undo_review)",
            [],
        )?;
        tx.commit()?;
        return Ok(n);
    }
    tx.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS chosen(sha BLOB PRIMARY KEY); DELETE FROM chosen;",
    )?;
    let count = if let Some(discovery) = &filter.discovery {
        if filter.space != "assets" {
            return Err("查找结果需要完整图库".into());
        }
        discovery.choose(&tx, e.all, &e.keys)?
    } else {
        let source = filter.source()?;
        let keys = serde_json::to_string(&e.keys)?;
        let sql = format!(
            "INSERT OR IGNORE INTO chosen SELECT v.sha {source}
        AND (:all OR v.sha IN (SELECT unhex(value) FROM json_each(:keys)))"
        );
        tx.execute(
        &sql,
        named_params! {":root":filter.root,":since":filter.since,":until":filter.until,
        ":topic":filter.topic,":pick":filter.pick_status,":flag":filter.flag,":minimum":filter.minimum,":favorites":filter.favorites,":all":e.all,":keys":keys},
    )?
    };
    if count == 0 {
        return Err("没有匹配的照片".into());
    }
    let value = e.value.trim();
    if value.len() > 4096 {
        return Err("文字过长".into());
    }
    let update=match e.action.as_str(){
        "flag" if ["keep","reject","unmarked"].contains(&value)=>Some("flag=?1"),
        "stars" if value.parse::<u8>().is_ok_and(|n|n<=5)=>Some("stars=CAST(?1 AS INTEGER)"),
        "favorite" if ["0","1"].contains(&value)=>Some("favorite=CAST(?1 AS INTEGER)"),
        "inbox"=>Some("inbox=1"),
        "finish"=>Some("inbox=0"),
        "tag" if !value.is_empty()=>Some("tags=CASE WHEN EXISTS(SELECT 1 FROM json_each(tags) WHERE value=?1) THEN tags ELSE json_insert(tags,'$[#]',?1) END"),
        "untag" if !value.is_empty()=>Some("tags=(SELECT json_group_array(value) FROM json_each(tags) WHERE value<>?1)"),
        _=>None,
    };
    if let Some(fields) = update {
        tx.execute("INSERT INTO undo_review SELECT (SELECT coalesce(max(batch),0)+1 FROM undo_review),v.* FROM review v JOIN chosen USING(sha)",[])?;
        tx.execute(
            "DELETE FROM undo_review WHERE batch <= (SELECT max(batch)-20 FROM undo_review)",
            [],
        )?;
        let sql = format!("UPDATE review SET {fields} WHERE sha IN chosen");
        if matches!(e.action.as_str(), "inbox" | "finish") {
            tx.execute(&sql, [])?;
        } else {
            tx.execute(&sql, [value])?;
        }
    } else {
        match e.action.as_str() {
            "curate" => {
                tx.execute(
                    "INSERT OR IGNORE INTO curated(sha) SELECT sha FROM chosen",
                    [],
                )?;
            }
            "uncurate" => {
                tx.execute("DELETE FROM curated WHERE sha IN chosen", [])?;
            }
            "note" => {
                tx.execute("UPDATE curated SET note=?1 WHERE sha IN chosen", [value])?;
            }
            "position" => {
                tx.execute(
                    "UPDATE curated SET position=?1 WHERE sha IN chosen",
                    [value.parse::<i64>()?],
                )?;
            }
            "topic" if !value.is_empty() => {
                tx.execute("INSERT OR IGNORE INTO topics(name) VALUES(?1)", [value])?;
                tx.execute(
                    "INSERT OR IGNORE INTO memberships SELECT sha,?1 FROM chosen",
                    [value],
                )?;
            }
            "untopic" => {
                tx.execute(
                    "UPDATE topics SET cover=NULL WHERE name=?1 AND cover IN chosen",
                    [value],
                )?;
                tx.execute(
                    "DELETE FROM memberships WHERE topic=?1 AND sha IN chosen",
                    [value],
                )?;
            }
            "cover" if count == 1 => {
                if tx.execute(
                    "UPDATE topics SET cover=(SELECT sha FROM chosen) WHERE name=?1 AND EXISTS
                    (SELECT 1 FROM memberships WHERE topic=?1 AND sha IN chosen)",
                    [value],
                )? == 0
                {
                    return Err("请指定照片所属专题".into());
                }
            }
            "draft" if !e.site.trim().is_empty() && !e.gallery.trim().is_empty() => {
                tx.execute(
                    "INSERT INTO drafts(sha,site,gallery,audience,gps,exif,origin,account,binding)
                    SELECT sha,?1,?2,?3,?4,?5,?6,?7,?8 FROM chosen WHERE true ON CONFLICT(sha,origin,account,site,gallery)
                    DO UPDATE SET audience=excluded.audience,gps=excluded.gps,exif=excluded.exif,binding=excluded.binding",
                    params![e.site.trim(), e.gallery.trim(), e.audience, e.gps, e.exif, e.origin, e.account, e.binding],
                )?;
            }
            "mock" => {
                tx.execute("INSERT OR IGNORE INTO ai_runs SELECT sha,'Mock','fixture-v1','complete' FROM chosen",[])?;
                tx.execute("INSERT OR IGNORE INTO recommendations SELECT sha,'Mock','recommended','模拟代表照片推荐' FROM chosen",[])?;
            }
            "later" | "dislike" => {
                tx.execute(
                    "UPDATE recommendations SET status=?1 WHERE sha IN chosen",
                    [&e.action],
                )?;
            }
            "dismiss" => {
                tx.execute(
                    "UPDATE recommendations SET status='ignored' WHERE sha IN chosen",
                    [],
                )?;
            }
            _ => return Err("无效的操作或参数".into()),
        }
    }
    tx.commit()?;
    Ok(count)
}

#[cfg(test)]
#[path = "workflow_tests.rs"]
mod tests;

pub fn check_revision(db: &Connection, library: &str, expected: &str) -> Result<()> {
    if crate::photo_page::revision(db, library)? != expected {
        return Err("图库已更新，请重新选择照片".into());
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Publication {
    id: i64,
    sha: String,
    site: String,
    gallery: String,
    version: String,
    audience: String,
    status: String,
}

pub fn history(db: &Connection, after: i64) -> Result<Vec<Publication>> {
    let mut stmt=db.prepare("SELECT rowid,hex(sha),site,gallery,version,audience,status FROM publications WHERE rowid>?1 ORDER BY rowid LIMIT 65")?;
    let rows = stmt.query_map([after], |r| {
        Ok(Publication {
            id: r.get(0)?,
            sha: r.get(1)?,
            site: r.get(2)?,
            gallery: r.get(3)?,
            version: r.get(4)?,
            audience: r.get(5)?,
            status: r.get(6)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
