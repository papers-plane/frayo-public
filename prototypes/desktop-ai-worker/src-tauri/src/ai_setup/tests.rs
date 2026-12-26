use super::*;
use tempfile::tempdir;

#[test]
fn only_pinned_official_sources() {
    let m = manifest().unwrap();
    assert!(m.files.iter().any(|i| i.path == "python.zip"));
    for url in [
        "http://www.python.org/x",
        "https://www.python.org.invalid/",
        "https://user@www.python.org/",
        "https://download.pytorch.org:8080",
        "https://localhost/",
    ] {
        assert!(!http::trusted(&tauri::Url::parse(url).unwrap(), true));
    }
    let cdn = tauri::Url::parse("https://cas-bridge.xethub.hf.co/path").unwrap();
    assert!(!http::trusted(&cdn, false));
    assert!(http::trusted(&cdn, true));
}

#[test]
fn exclusive_lock_and_atomic_switch() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let one = exclusive(root).unwrap();
    assert!(exclusive(root).is_err());
    drop(one);
    let _two = exclusive(root).unwrap();
    let mut slots = Slots {
        active: Some(Uuid::new_v4().to_string()),
        previous: Some(Uuid::new_v4().to_string()),
    };
    write_slots(root, &slots).unwrap();
    assert_eq!(read_slots(root).unwrap().active, slots.active);
    std::mem::swap(&mut slots.active, &mut slots.previous);
    write_slots(root, &slots).unwrap();
    assert_eq!(read_slots(root).unwrap().active, slots.active);
    fs::write(root.join("slots.json"), br#"{"active":"../foreign"}"#).unwrap();
    assert!(read_slots(root).is_err());
}

fn fixture() -> Item {
    Item {
        path: "sample.bin".into(),
        size: 3,
        url: "https://www.python.org".into(),
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),
    }
}

#[test]
fn complete_partial_reuse_and_corruption() {
    let tmp = tempdir().unwrap();
    let item = fixture();
    let part = tmp.path().join("sample.bin.part");
    fs::write(&part, b"abd").unwrap();
    assert!(!verify(&part, &item).unwrap());
    fs::write(&part, b"abc").unwrap();
    download(tmp.path(), &item, 0).unwrap();
    assert!(!part.exists());
    download(tmp.path(), &item, 0).unwrap();
    assert_eq!(fs::read(tmp.path().join("sample.bin")).unwrap(), b"abc");
}

#[test]
fn remove_preserves_unmanaged_files() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let managed = root.join("versions").join(Uuid::new_v4().to_string());
    let user = root.join("versions").join(Uuid::new_v4().to_string());
    fs::create_dir_all(&managed).unwrap();
    fs::create_dir_all(&user).unwrap();
    fs::write(managed.join(".frayo-managed"), b"test").unwrap();
    fs::write(user.join("sample"), b"test").unwrap();
    fs::write(root.join("catalog"), b"test").unwrap();
    remove(
        root,
        &manifest().unwrap(),
        &Supervisor::default(),
        &Jobs::default(),
    )
    .unwrap();
    assert!(!managed.exists());
    assert!(user.join("sample").exists() && root.join("catalog").exists());
}

#[test]
#[ignore = "requires network access to official distribution hosts"]
fn official_download() {
    let tmp = tempdir().unwrap();
    let m = manifest().unwrap();
    for i in &m.files {
        if i.path == "python.zip"
            || i.path.contains("certifi-")
            || i.path.starts_with("models/") && i.path.ends_with("/config.json")
        {
            println!("testing {}", i.path);
            download(tmp.path(), i, 0).unwrap();
            assert!(verify(&tmp.path().join(&i.path), i).unwrap());
        }
    }
}

#[test]
#[ignore = "real Windows device"]
fn hardware_probe() {
    let h = hardware::inspect();
    let data = serde_json::to_value(h).unwrap();
    println!("{data}");
    assert!(data["ramBytes"].as_u64().unwrap() > 0);
    assert!(data["cpu"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(hardware::free(tempdir().unwrap().path()).unwrap() > 0);
}

#[test]
#[ignore = "large official download, isolated temporary directory"]
fn download_and_resume_cpu() {
    let tmp = tempdir().unwrap();
    let m = manifest().unwrap();
    let start = std::time::Instant::now();
    let mut done = 0;
    for item in &m.files {
        println!("fetch {}", item.path);
        if item.path == "python.zip" || item.path.contains("/torch-") {
            let partial = tmp.path().join(format!("{}.part", item.path));
            fs::create_dir_all(partial.parent().unwrap()).unwrap();
            let mut file = File::create_new(partial).unwrap();
            let mut buf = [0u8; 8192];
            let first = http::Response::open(&item.url, 0, item.size).unwrap();
            let n = first.read(&mut buf).unwrap();
            assert!(n > 0);
            file.write_all(&buf[..n]).unwrap();
            drop(first);
            let resumed = http::Response::open(&item.url, n as u64, item.size).unwrap();
            println!("resume requested={n} offset={}", resumed.offset);
        }
        fetch(tmp.path(), item, done, None).unwrap();
        done += item.size;
    }
    println!("first run {} bytes {:?}", done, start.elapsed());
    let warm = std::time::Instant::now();
    for item in &m.files {
        download(tmp.path(), item, 0).unwrap();
    }
    println!("warm {:?}", warm.elapsed());
}

#[test]
#[ignore = "requires network access to official model CDN"]
fn model_weight_headers() {
    for item in &manifest().unwrap().files {
        if item.path.starts_with("models/") && item.size > 50_000_000 {
            println!("probe {}", item.path);
            let response = http::Response::open(&item.url, 8192, item.size).unwrap();
            println!("accepted offset {}", response.offset);
            let mut buf = [0u8; 1024];
            assert!(response.read(&mut buf).unwrap() > 0);
        }
    }
}

#[test]
fn cuda_changes_only_the_torch_wheel() {
    let cpu=manifest().unwrap();
    let cuda=gpu_manifest().unwrap();
    assert_eq!(cpu.files.len(),cuda.files.len());
    let mut changed=0;
    for (c,g) in cpu.files.iter().zip(&cuda.files) {
        if c.path!=g.path {
            assert!(c.path.starts_with("wheels/torch-")&&g.path.contains("+cu128"));
            changed+=1;
        }else{
            assert_eq!((&c.sha256,c.size,&c.url),(&g.sha256,g.size,&g.url));
        }
    }
    assert_eq!(changed,1);
    assert!(cuda.installed_bytes>cpu.installed_bytes);
}
