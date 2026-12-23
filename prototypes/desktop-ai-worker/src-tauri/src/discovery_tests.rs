use super::*;
use crate::catalog::Catalogs;
use std::time::Instant;

#[test]
fn synthetic_discovery_at_ten_and_fifty_thousand() -> Result<()> {
    for n in [10000, 50000] {
        let dir = tempfile::tempdir()?;
        let catalogs = Catalogs::new(dir.path().into())?;
        let library = catalogs.create("synthetic")?;
        let other = catalogs.create("empty")?;
        let mut db = catalogs.library(&library)?;
        db.execute_batch(&format!("INSERT INTO roots(id,path,identity) VALUES(1,'test','test');
          WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<{n})
          INSERT INTO analysis(id,cache_key,scan_tag,width,height,orientation,capture_local,camera_make,camera_model,lens_model,
            latitude,longitude,iso,aperture,exposure_s,sha256,exif_state,perceptual_state)
          SELECT i,'test','test',800,1200,6,
            CASE WHEN i%4<>0 THEN printf('2024-03-%02dT12:00:00',1+i%3) END,'Synthetic','ABC','L1',
            CASE WHEN i%2=0 THEN (i%181)-90 END,CASE WHEN i%2=0 THEN (i%361)-180 END,100,4,0.01,
            unhex(printf('%064x',i)),'available','limited' FROM seq;
          INSERT INTO photos(root_id,path,filename,format,state,analysis_id,size,imported,modified)
          SELECT 1,printf('album/%06d.jpg',id),printf('%06d.jpg',id),'jpg','valid',id,100+id%16,1700000000,1670000000 FROM analysis;
          UPDATE review SET stars=4,flag='keep',tags='[\"test\"]';
          INSERT INTO curated(sha) SELECT sha FROM review;
          INSERT INTO topics(name) VALUES('trip');
          INSERT INTO memberships SELECT sha,'trip' FROM review;"))?;
        let f = Filter::default();
        let t = Instant::now();
        let summary = dates(&db, &f, "2024-03", "2024-03-02")?;
        assert_eq!(summary.groups.len(), 3);
        assert_eq!(summary.previous.as_deref(), Some("2024-03-01"));
        assert_eq!(summary.next.as_deref(), Some("2024-03-03"));
        let date_ms = t.elapsed().as_millis();
        let daily = Filter {
            day: "2024-03-02".into(),
            ..Default::default()
        };
        let first = page(&db, &daily, "capture", true, None)?;
        let next = page(&db, &daily, "capture", true, Some(first[63].cursor.clone()))?;
        assert_eq!(first[64].path, next[0].path);
        let world = Filter {
            bounds: Some([-180., -90., 180., 90.]),
            ..Default::default()
        };
        let rev = crate::photo_page::revision(&db, &library)?;
        let request = || Request::Cells {
            filter: Filter {
                bounds: world.bounds,
                ..Default::default()
            },
            level: 0,
        };
        assert!(query(&mut db, &library, &rev, request()).is_err());
        query(
            &mut db,
            &library,
            &rev,
            Request::SetPrivacy { enabled: true },
        )?;
        let t = Instant::now();
        let cells = cells(&db, &world, 0, true)?;
        assert_eq!(cells.iter().map(|c| c.count).sum::<i64>(), n / 2);
        let map_ms = t.elapsed().as_millis();
        let filter = Filter {
            make: "synthetic".into(),
            model: "bc".into(),
            lens: "L1".into(),
            format: "jpeg".into(),
            tag: "test".into(),
            topic: "trip".into(),
            flag: "keep".into(),
            stars: Some(4),
            min_width: Some(1200),
            max_height: Some(800),
            gps: Some(true),
            complete: Some(true),
            since: "2024-03-01".into(),
            until: "2024-03-03".into(),
            ..Default::default()
        };
        let t = Instant::now();
        let rows = page(&db, &filter, "size", true, None)?;
        assert_eq!(rows.len(), 65);
        assert!(rows.iter().all(|p| p.time_source == "EXIF"));
        let filter_ms = t.elapsed().as_millis();
        let t = Instant::now();
        for sort in [
            "capture", "import", "name", "size", "pixels", "stars", "modified",
        ] {
            for desc in [true, false] {
                let a = page(&db, &f, sort, desc, None)?;
                let b = page(&db, &f, sort, desc, Some(a[63].cursor.clone()))?;
                assert_eq!(a[64].path, b[0].path);
            }
        }
        let sorts_ms = t.elapsed().as_millis();
        assert_eq!(
            page(&db, &f, "capture", false, None)?[0].time_source,
            "文件修改时间"
        );
        assert!(!privacy(&catalogs.library(&other)?)?);
        assert!(page(&catalogs.library(&other)?, &f, "capture", true, None)?.is_empty());
        assert!(query(&mut db, &library, "stale", Request::Privacy).is_err());
        db.execute("CREATE TEMP TABLE chosen(sha BLOB PRIMARY KEY)", [])?;
        assert_eq!(filter.choose(&db, true, &[])?, (n / 4) as usize);
        eprintln!("synthetic n={n}: dates={date_ms}ms map={map_ms}ms filtered_page={filter_ms}ms 28_sort_pages={sorts_ms}ms");
    }
    Ok(())
}
