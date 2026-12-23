use super::*;
use crate::catalog::Catalogs;
use std::time::Instant;

fn edit(db: &mut Connection, filter: &Filter, command: &Edit) -> Result<usize> {
    super::edit(db, filter, command, None)
}

fn action(action: &str, value: &str) -> Edit {
    Edit {
        action: action.into(),
        value: value.into(),
        all: true,
        ..Default::default()
    }
}

#[test]
fn indexed_curation_handles_ten_thousand_versions_and_undo() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let catalogs = Catalogs::new(temp.path().into())?;
    let id = catalogs.create("synthetic")?;
    let mut db = catalogs.library(&id)?;
    db.execute_batch("INSERT INTO roots(id,path,identity) VALUES(1,'fixtures','fixtures');
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
        INSERT INTO analysis(id,cache_key,scan_tag,sha256,exif_state,perceptual_state)
        SELECT i,'synthetic','synthetic',unhex(printf('%064x',i)),'missing','limited' FROM n;
        INSERT INTO photos(root_id,path,state,analysis_id) SELECT 1,id||'.jpg','valid',id FROM analysis;")?;
    let inbox = Filter {
        space: "inbox".into(),
        ..Default::default()
    };
    let started = Instant::now();
    let first = page(&db, &inbox, None)?;
    assert_eq!(first.len(), 65);
    let second = page(&db, &inbox, Some((0, first[63].sha.clone())))?;
    assert!(second[0].sha > first[63].sha);
    let pages = started.elapsed();
    let started = Instant::now();
    assert_eq!(edit(&mut db, &inbox, &action("flag", "keep"))?, 10000);
    let batch = started.elapsed();
    edit(&mut db, &inbox, &action("stars", "5"))?;
    edit(&mut db, &inbox, &action("tag", "测试"))?;
    assert_eq!(edit(&mut db, &inbox, &action("undo", ""))?, 10000);
    let item = &page(&db, &inbox, None)?[0];
    assert_eq!((&*item.tags, item.stars, &*item.flag), ("[]", 5, "keep"));
    let only = |act: &str, val: &str| Edit {
        all: false,
        keys: vec![item.sha.clone()],
        ..action(act, val)
    };
    edit(&mut db, &inbox, &only("mock", ""))?;
    let space = |s: &str| Filter {
        space: s.into(),
        ..Default::default()
    };
    assert!(page(&db, &space("curated"), None)?.is_empty());
    assert!(page(&db, &space("picks"), None)?[0]
        .details
        .contains("Mock"));
    edit(&mut db, &inbox, &only("curate", ""))?;
    for topic in ["A", "B"] {
        edit(&mut db, &space("curated"), &only("topic", topic))?;
    }
    edit(&mut db, &space("curated"), &only("cover", "B"))?;
    assert!(page(&db, &space("curated"), None)?[0]
        .topics
        .contains("B ★"));
    let draft = Edit {
        site: "site".into(),
        gallery: "gallery".into(),
        audience: "Friends".into(),
        gps: "strip".into(),
        exif: "strip".into(),
        ..only("draft", "")
    };
    edit(&mut db, &inbox, &draft)?;
    assert!(page(&db, &space("drafts"), None)?[0]
        .details
        .contains("Friends"));
    assert!(page(&db, &space("published"), None)?.is_empty());
    db.execute(
        "UPDATE photos SET path='renamed.jpg' WHERE analysis_id=1",
        [],
    )?;
    assert_eq!(page(&db, &space("curated"), None)?[0].path, "renamed.jpg");
    db.execute_batch(
        "INSERT INTO analysis(id,cache_key,scan_tag,sha256,exif_state,perceptual_state)
        VALUES(10001,'changed','changed',randomblob(32),'missing','limited');
        UPDATE photos SET analysis_id=10001 WHERE path='renamed.jpg';",
    )?;
    assert!(page(&db, &space("curated"), None)?.is_empty());
    assert_eq!(
        db.query_row(
            "SELECT flag FROM review JOIN analysis ON sha256=sha WHERE id=10001",
            [],
            |r| r.get::<_, String>(0)
        )?,
        "unmarked"
    );
    assert!(super::edit(
        &mut db,
        &inbox,
        &action("finish", ""),
        Some((&id, "expired"))
    )
    .is_err());
    let missing = Filter {
        space: "inbox".into(),
        root: Some(2),
        ..Default::default()
    };
    assert!(page(&db, &missing, None)?.is_empty());
    assert!(edit(&mut db, &missing, &action("finish", "")).is_err());
    let undated = Filter {
        space: "inbox".into(),
        since: "2026-01-01".into(),
        ..Default::default()
    };
    assert!(page(&db, &undated, None)?.is_empty());
    assert!(history(&db, 0)?.is_empty());
    db.execute("INSERT INTO publications SELECT sha,'site','gallery','v1','Friends','published' FROM curated",[])?;
    let published = history(&db, 0)?;
    assert_eq!(published.len(), 1);
    assert_eq!(published[0].audience, "Friends");
    db.execute("UPDATE publications SET status='withdrawn'", [])?;
    assert_eq!(history(&db, 0)?[0].status, "withdrawn");
    assert_eq!(
        db.query_row("SELECT count(*) FROM photos", [], |r| r.get::<_, i64>(0))?,
        10000
    );
    eprintln!("10000 synthetic content versions: two pages {pages:?}, batch keep {batch:?}");
    Ok(())
}
