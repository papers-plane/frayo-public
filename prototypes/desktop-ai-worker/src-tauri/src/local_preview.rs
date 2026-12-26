//! One ephemeral, capability-scoped website per Desktop process.
//! No file paths, arbitrary URLs or credentials cross the HTTP boundary.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    io::{self, Cursor, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex, RwLock,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

#[cfg(not(test))]
const HTML: &str = include_str!("../../preview-dist/index.html");
#[cfg(test)]
const HTML: &str = "<!doctype html><script type=\"module\">console.log('preview')</script>";
const BAD: &str = "预览内容不完整，请检查页面与图片引用。";
const STOPPED: &str = "本机预览已停止，请重新启动。";
const NETWORK: &str = "无法启动本机预览，请重试。";
const LIMIT: usize = 128 * 1024 * 1024;

// Fixed, project-owned derivatives. A request never becomes a filesystem path.
fn built_in(src: &str) -> Option<&'static [u8]> {
    macro_rules! pictures {
        ($($id:literal),*) => { match src {
            $(concat!("/creative/",$id,".jpg")=>Some(include_bytes!(concat!("../../public/creative/",$id,".jpg"))),)*
            _=>None
        } }
    }
    pictures!(
        "m0", "m1", "m2", "m3", "m4", "m5", "p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8",
        "p9", "p10"
    )
}

struct Snapshot {
    id: String,
    json: Vec<u8>,
    images: HashMap<String, &'static [u8]>,
    revision: usize,
}
fn check_derivative(src: &str) -> Result<(), String> {
    use image::{ImageFormat, ImageReader};
    let (mime, payload) = src.split_once(',').ok_or(BAD)?;
    let format = match mime {
        "data:image/jpeg;base64" => ImageFormat::Jpeg,
        "data:image/png;base64" => ImageFormat::Png,
        _ => return Err(BAD.into()),
    };
    if payload.len() > 12 * 1024 * 1024 {
        return Err(BAD.into());
    }
    let data = STANDARD.decode(payload).map_err(|_| BAD)?;
    // Desktop's thumbnail renderer strips metadata. Refuse untrusted EXIF
    // or text chunks rather than serving imported originals or GPS records.
    let markers: &[&[u8]] = if format == ImageFormat::Png {
        &[b"eXIf", b"iTXt", b"tEXt", b"zTXt"]
    } else {
        &[b"\xff\xe1", b"\xff\xed", b"\xff\xfe"]
    };
    if markers
        .iter()
        .any(|m| data.windows(m.len()).any(|w| w == *m))
    {
        return Err("图片含额外元数据，请重新从图库添加。".into());
    }
    let (w, h) = ImageReader::with_format(Cursor::new(data), format)
        .into_dimensions()
        .map_err(|_| BAD)?;
    if w == 0 || h == 0 || w > 1280 || h > 1280 {
        return Err("请使用图库生成的预览图。".into());
    }
    Ok(())
}
impl Snapshot {
    fn new(mut site: Value) -> Result<Self, String> {
        let id = site["id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(BAD)?
            .to_owned();
        let pages = site["pages"].as_array().ok_or(BAD)?;
        if pages.is_empty() || site["version"] != 1 {
            return Err(BAD.into());
        }
        let mut refs = HashSet::new();
        for field in ["cover", "logo"] {
            if let Some(id) = site[field].as_str().filter(|id| !id.is_empty()) {
                refs.insert(id.to_owned());
            }
        }
        for page in pages {
            if let Some(cover) = page["cover"].as_str() {
                if !cover.is_empty() {
                    refs.insert(cover.to_owned());
                }
            }
            for block in page["blocks"].as_array().ok_or(BAD)? {
                for shot in block["shots"].as_array().into_iter().flatten() {
                    refs.insert(shot["id"].as_str().ok_or(BAD)?.to_owned());
                }
            }
        }
        let media = site
            .get_mut("media")
            .and_then(Value::as_array_mut)
            .ok_or(BAD)?;
        media.retain(|m| m["id"].as_str().is_some_and(|key| refs.contains(key)));
        let mut images = HashMap::new();
        let mut size = 0usize;
        for m in media {
            if !refs.remove(m["id"].as_str().ok_or(BAD)?) {
                return Err(BAD.into());
            }
            let src = m["src"].as_str().ok_or(BAD)?;
            size = size.saturating_add(src.len());
            if size > LIMIT {
                return Err("网站超过本机预览的 128 MiB 限制，请减少图片后再试。".into());
            }
            if let Some(bytes) = built_in(src) {
                images.insert(src[1..].to_owned(), bytes);
                m["src"] = format!(".{src}").into();
            } else {
                check_derivative(src)?;
            }
        }
        if !refs.is_empty() {
            return Err(BAD.into());
        }
        let json = serde_json::to_vec(&site).map_err(|_| BAD)?;
        if json.len() > LIMIT {
            return Err("网站内容过大，请减少图片。".into());
        }
        Ok(Self {
            id,
            json,
            images,
            revision: 1,
        })
    }
}

fn policy() -> &'static str {
    static VALUE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    VALUE.get_or_init(||{
        let script=regex::Regex::new(r"(?is)<script\b[^>]*>(.*?)</script>").unwrap();
        let hashes=script.captures_iter(HTML).map(|c|{
            let text=c[1].replace("\r\n","\n").replace('\r',"\n");
            format!("'sha256-{}'",STANDARD.encode(Sha256::digest(text.as_bytes())))
        }).collect::<Vec<_>>().join(" ");
        format!("default-src 'none'; script-src {hashes}; style-src 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'")
    })
}

fn respond(s: &mut TcpStream, code: &str, kind: &str, bytes: &[u8], head: bool) -> io::Result<()> {
    write!(s,"HTTP/1.1 {code}\r\nConnection: close\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin\r\nCross-Origin-Opener-Policy: same-origin\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: {}\r\n\r\n",bytes.len(),policy())?;
    if !head {
        s.write_all(bytes)?;
    }
    Ok(())
}
struct Context {
    host: String,
    prefix: String,
    current: RwLock<Arc<Snapshot>>,
    stopped: AtomicBool,
    active: AtomicUsize,
    last: Mutex<Instant>,
}
impl Context {
    fn route(&self, bytes: &[u8]) -> Option<(String, bool)> {
        let mut headers = [httparse::EMPTY_HEADER; 48];
        let mut req = httparse::Request::new(&mut headers);
        if req.parse(bytes).ok()?.is_partial() || req.version != Some(1) {
            return None;
        }
        let head = match req.method? {
            "GET" => false,
            "HEAD" => true,
            _ => return None,
        };
        let tail = req.path?.strip_prefix(&self.prefix)?;
        let mut host = false;
        for h in req.headers.iter() {
            if h.name.eq_ignore_ascii_case("host") {
                if host || h.value != self.host.as_bytes() {
                    return None;
                }
                host = true;
            }
            if h.name.eq_ignore_ascii_case("origin")
                && h.value != format!("http://{}", self.host).as_bytes()
            {
                return None;
            }
            if h.name.eq_ignore_ascii_case("sec-fetch-site")
                && h.value != b"none"
                && h.value != b"same-origin"
            {
                return None;
            }
            if h.name.eq_ignore_ascii_case("transfer-encoding")
                || h.name.eq_ignore_ascii_case("content-length") && h.value != b"0"
            {
                return None;
            }
        }
        host.then(|| (tail.to_owned(), head))
    }

    fn serve(&self, mut stream: TcpStream) -> io::Result<()> {
        stream.set_read_timeout(Some(Duration::from_millis(1200)))?;
        stream.set_write_timeout(Some(Duration::from_secs(4)))?;
        let mut buf = [0u8; 16384];
        let mut n = 0;
        let started = Instant::now();
        while n < buf.len() && started.elapsed() < Duration::from_secs(2) {
            let read = stream.read(&mut buf[n..])?;
            if read == 0 {
                return Ok(());
            }
            n += read;
            if buf[..n].windows(4).any(|x| x == b"\r\n\r\n") {
                break;
            }
        }
        if self.stopped.load(Ordering::Acquire) {
            return Ok(());
        }
        let Some((path, head)) = self.route(&buf[..n]) else {
            return respond(&mut stream, "404 Not Found", "text/plain", b"", true);
        };
        let snapshot = self.current.read().unwrap().clone();
        let revision = snapshot.revision.to_string();
        let (kind, data) = match path.as_str() {
            "" => ("text/html; charset=utf-8", HTML.as_bytes()),
            "site.json" => ("application/json; charset=utf-8", snapshot.json.as_slice()),
            "revision" => ("text/plain", revision.as_bytes()),
            name => match snapshot.images.get(name) {
                Some(bytes) => ("image/jpeg", *bytes),
                None => return respond(&mut stream, "404 Not Found", "text/plain", b"", true),
            },
        };
        *self.last.lock().unwrap() = Instant::now();
        respond(&mut stream, "200 OK", kind, data, head)
    }
}

struct Session {
    context: Arc<Context>,
    listener: Option<JoinHandle<()>>,
}
impl Session {
    fn start(snapshot: Snapshot) -> Result<Self, String> {
        let tcp = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| NETWORK)?;
        tcp.set_nonblocking(true).map_err(|_| NETWORK)?;
        let ctx = Arc::new(Context {
            host: tcp.local_addr().map_err(|_| NETWORK)?.to_string(),
            prefix: format!("/{}/", uuid::Uuid::new_v4().simple()),
            current: RwLock::new(Arc::new(snapshot)),
            active: AtomicUsize::new(0),
            stopped: AtomicBool::new(false),
            last: Mutex::new(Instant::now()),
        });
        let context = ctx.clone();
        let listener = thread::Builder::new()
            .name("local-preview".into())
            .spawn(move || {
                while !ctx.stopped.load(Ordering::Acquire)
                    && ctx.last.lock().unwrap().elapsed() < Duration::from_secs(30 * 60)
                {
                    match tcp.accept() {
                        Ok((stream, peer))
                            if peer.ip().is_loopback()
                                && ctx.active.load(Ordering::Relaxed) < 12 =>
                        {
                            ctx.active.fetch_add(1, Ordering::Relaxed);
                            let client = ctx.clone();
                            if thread::Builder::new()
                                .spawn(move || {
                                    let _ = client.serve(stream);
                                    client.active.fetch_sub(1, Ordering::Relaxed);
                                })
                                .is_err()
                            {
                                ctx.active.fetch_sub(1, Ordering::Relaxed);
                            }
                        }
                        Ok(_) => {}
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                            thread::park_timeout(Duration::from_millis(25))
                        }
                        Err(_) => break,
                    }
                }
                ctx.stopped.store(true, Ordering::Release);
            })
            .map_err(|_| NETWORK)?;
        Ok(Self {
            context,
            listener: Some(listener),
        })
    }
    fn url(&self) -> String {
        format!("http://{}{}", self.context.host, self.context.prefix)
    }
    fn refresh(&self, mut next: Snapshot) -> Result<(), String> {
        let mut snapshot = self.context.current.write().unwrap();
        if next.id != snapshot.id {
            return Err("当前正在预览其他网站，请重新启动预览。".into());
        }
        next.revision = snapshot.revision + 1;
        *snapshot = Arc::new(next);
        Ok(())
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        self.context.stopped.store(true, Ordering::Release);
        if let Some(thread) = self.listener.take() {
            thread.thread().unpark();
            let _ = thread.join();
        }
    }
}

#[cfg(windows)]
fn open(url: &str) -> bool {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let target: Vec<u16> = url.encode_utf16().chain([0]).collect();
    let none = std::ptr::null();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            windows_sys::core::w!("open"),
            target.as_ptr(),
            none,
            none,
            SW_SHOWNORMAL,
        )
    };
    result as usize > 32
}
#[cfg(not(windows))]
fn open(_: &str) -> bool {
    false
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    url: Option<String>,
    site_id: Option<String>,
    revision: usize,
    opened: bool,
}

#[derive(Default, Clone)]
pub struct Preview(Arc<Mutex<Option<Session>>>);
impl Preview {
    fn manage(&self, action: &str, site: Option<Value>) -> Result<Status, String> {
        let mut current = self.0.lock().map_err(|_| NETWORK)?;
        if current
            .as_ref()
            .is_some_and(|s| s.context.stopped.load(Ordering::Acquire))
        {
            current.take();
        }
        match action {
            "start" => {
                let new = Session::start(Snapshot::new(site.ok_or(BAD)?)?)?;
                *current = Some(new);
            }
            "refresh" => current
                .as_ref()
                .ok_or(STOPPED)?
                .refresh(Snapshot::new(site.ok_or(BAD)?)?)?,
            "stop" => {
                current.take();
            }
            "status" => {}
            "open" if current.is_some() => {}
            "open" => return Err(STOPPED.into()),
            _ => return Err(BAD.into()),
        }
        let Some(session) = current.as_ref() else {
            return Ok(Status::default());
        };
        let url = session.url();
        let snapshot = session.context.current.read().map_err(|_| NETWORK)?.clone();
        let opened = matches!(action, "start" | "open") && open(&url);
        Ok(Status {
            url: Some(url),
            site_id: Some(snapshot.id.clone()),
            revision: snapshot.revision,
            opened,
        })
    }
}

#[tauri::command]
pub async fn preview_manage(
    state: tauri::State<'_, Preview>,
    action: String,
    site: Option<Value>,
) -> Result<Status, String> {
    let service = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.manage(&action, site))
        .await
        .map_err(|_| NETWORK)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Value {
        json!({"version":1,"id":"demo","title":"one",
            "pages":[{"blocks":[{"shots":[{"id":"used"}]}]}],
            "media":[{"id":"used","src":"/creative/m0.jpg"},{"id":"unused","src":"/creative/p0.jpg"}]})
    }

    fn get(s: &Session, tail: &str) -> Vec<u8> {
        let ctx = &s.context;
        let mut stream = TcpStream::connect(&ctx.host).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        write!(
            stream,
            "GET {}{} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
            ctx.prefix, tail, ctx.host
        )
        .unwrap();
        let mut out = vec![];
        stream.read_to_end(&mut out).unwrap();
        out
    }

    #[test]
    fn preview_loopback_refresh_stop_and_restart() {
        let mut site = fixture();
        let s = Session::start(Snapshot::new(site.clone()).unwrap()).unwrap();
        let host = s.context.host.clone();
        assert!(host.starts_with("127.0.0.1:"));
        let html = String::from_utf8(get(&s, "")).unwrap();
        assert!(html.starts_with("HTTP/1.1 200 OK"));
        assert!(html.contains("script-src 'sha256-") && html.contains("frame-ancestors 'none'"));
        assert!(
            html.contains("Cache-Control: no-store")
                && !html.contains("Access-Control-Allow-Origin")
        );
        let body = String::from_utf8(get(&s, "site.json")).unwrap();
        assert!(body.contains("./creative/m0.jpg") && !body.contains("unused"));
        assert!(get(&s, "creative/m0.jpg").ends_with(built_in("/creative/m0.jpg").unwrap()));
        assert!(get(&s, "revision").ends_with(b"1"));
        site["title"] = "changed".into();
        site["pages"][0]["blocks"] = json!([]);
        s.refresh(Snapshot::new(site.clone()).unwrap()).unwrap();
        assert!(get(&s, "revision").ends_with(b"2"));
        assert!(String::from_utf8(get(&s, "site.json"))
            .unwrap()
            .contains("changed"));
        assert!(get(&s, "creative/m0.jpg").starts_with(b"HTTP/1.1 404"));
        site["id"] = "other".into();
        assert!(s.refresh(Snapshot::new(site).unwrap()).is_err());
        let token = s.context.prefix.clone();
        drop(s);
        assert!(TcpStream::connect(&host).is_err());
        let next = Session::start(Snapshot::new(fixture()).unwrap()).unwrap();
        assert_ne!(next.context.prefix, token);
    }

    #[test]
    fn preview_rejects_out_of_scope_requests() {
        let s = Session::start(Snapshot::new(fixture()).unwrap()).unwrap();
        let c = &s.context;
        for tail in [
            "creative/p0.jpg",
            "../site.json",
            "%2e%2e/site.json",
            "creative/m0.jpg?extra",
            "files/any",
        ] {
            assert!(get(&s, tail).starts_with(b"HTTP/1.1 404"));
        }
        for (method, path, host, extra) in [
            ("GET", "/", c.host.as_str(), ""),
            ("GET", "/other/site.json", c.host.as_str(), ""),
            ("POST", c.prefix.as_str(), c.host.as_str(), ""),
            ("GET", c.prefix.as_str(), "localhost", ""),
            (
                "GET",
                c.prefix.as_str(),
                c.host.as_str(),
                "Origin: https://example.invalid\r\n",
            ),
            (
                "GET",
                c.prefix.as_str(),
                c.host.as_str(),
                "Sec-Fetch-Site: cross-site\r\n",
            ),
            ("GET", c.prefix.as_str(), c.host.as_str(), "Host: other\r\n"),
            (
                "GET",
                c.prefix.as_str(),
                c.host.as_str(),
                "Transfer-Encoding: chunked\r\n",
            ),
        ] {
            assert!(c
                .route(
                    format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\n{extra}\r\n").as_bytes()
                )
                .is_none());
        }
    }

    #[test]
    fn preview_site_identity_uses_media_scope() {
        for field in ["logo", "cover"] {
            let mut site = fixture();
            site[field] = "unused".into();
            let snapshot = Snapshot::new(site.clone()).unwrap();
            assert!(snapshot.images.contains_key("creative/p0.jpg"));
            site[field] = "missing".into();
            assert!(Snapshot::new(site).is_err());
        }
    }

    #[test]
    fn preview_only_registered_derivatives() {
        let mut site = fixture();
        for src in [
            "file:///not-a-source",
            "https://example.invalid/photo.jpg",
            "/creative/no.jpg",
            "data:image/png;base64,YQ==",
            "data:image/jpeg;base64,/+E=",
        ] {
            site["media"][0]["src"] = src.into();
            assert!(Snapshot::new(site.clone()).is_err());
        }
        for format in [image::ImageFormat::Png, image::ImageFormat::Jpeg] {
            let mut image = Cursor::new(Vec::new());
            image::DynamicImage::new_rgb8(16, 16)
                .write_to(&mut image, format)
                .unwrap();
            site["media"][0]["src"] = format!(
                "data:{};base64,{}",
                format.to_mime_type(),
                STANDARD.encode(image.into_inner())
            )
            .into();
            assert!(Snapshot::new(site.clone()).is_ok());
        }
        site["media"][0]["id"] = "not-used".into();
        assert!(Snapshot::new(site).is_err());
    }
}
