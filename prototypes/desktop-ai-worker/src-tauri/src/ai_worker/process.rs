use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver, SyncSender},
    thread,
    time::{Duration, Instant},
};

const MAX_REPLY: usize = 64 * 1024;

pub(super) struct Process {
    child: Child,
    outgoing: SyncSender<Value>,
    incoming: Receiver<Value>,
    next_id: u64,
    pub(super) snapshot: Option<Value>,
}

impl Process {
    pub(super) fn start(
        python: &Path,
        script: &Path,
        backend: &str,
    ) -> Result<(Self, Value), &'static str> {
        let mut command = Command::new(python);
        if python.ends_with("runtime/python.exe") {
            let root = python.parent().unwrap().parent().unwrap();
            command.env("FRAYO_MODEL_DIR",root.join("models/siglip-base-patch16-224/7fd15f0689c79d79e38b1c2e2e2370a7bf2761ed"))
                .env("FRAYO_TRANSLATION_MODEL_DIR",root.join("models/opus-mt-zh-en/cf109095479db38d6df799875e34039d4938aaa6"))
                .env("LOCALAPPDATA",root.join("cache"));
        }
        command
            .args(["-I", "-B", "-u"])
            .arg(script)
            .args(["--backend", backend])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = command.spawn().map_err(|_| "spawn_failed")?;
        let mut stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        let (outgoing, requests) = mpsc::sync_channel::<Value>(1);
        let (responses, incoming) = mpsc::sync_channel(1);
        thread::spawn(move || {
            for request in requests {
                if serde_json::to_writer(&mut stdin, &request).is_err()
                    || stdin.write_all(b"\n").is_err()
                    || stdin.flush().is_err()
                {
                    break;
                }
            }
        });
        thread::spawn(move || {
            let mut stdout = BufReader::new(stdout);
            loop {
                let mut line = Vec::new();
                let read = (&mut stdout).take(MAX_REPLY as u64 + 1).read_until(b'\n', &mut line);
                if !matches!(read, Ok(1..=MAX_REPLY)) || line.last() != Some(&b'\n') {
                    break;
                }
                let Ok(reply) = serde_json::from_slice(&line) else {
                    break;
                };
                if responses.send(reply).is_err() {
                    break;
                }
            }
        });
        let mut process = Self { child, outgoing, incoming, next_id: 1, snapshot: None };
        let info = process.receive(0, Duration::from_secs(30))?;
        Ok((process, info))
    }

    pub(super) fn pid(&self) -> u32 {
        self.child.id()
    }

    pub(super) fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub(super) fn request(
        &mut self,
        method: &str,
        pixels: Option<Vec<u8>>,
        timeout: Duration,
    ) -> Result<Value, &'static str> {
        let request = match pixels {
            Some(pixels) => json!({"method": method, "rgb": pixels}),
            None => json!({"method": method}),
        };
        self.call(request,timeout)
    }

    pub(super) fn call(&mut self,mut request:Value,timeout:Duration)->Result<Value,&'static str>{
        let id=self.next_id;
        self.next_id+=1;
        request["id"]=id.into();
        request["v"]=1.into();
        self.outgoing.try_send(request).map_err(|_| "worker_disconnected")?;
        self.receive(id, timeout)
    }

    fn receive(&mut self, id: u64, timeout: Duration) -> Result<Value, &'static str> {
        self.snapshot = None;
        let mut reply = self.incoming.recv_timeout(timeout).map_err(|error| match error {
            mpsc::RecvTimeoutError::Timeout => "worker_timeout",
            mpsc::RecvTimeoutError::Disconnected => "worker_disconnected",
        })?;
        if reply["v"] != 1 || reply["id"] != id {
            return Err("protocol_error");
        }
        self.snapshot = reply.get_mut("health").map(Value::take);
        match reply.get("error").and_then(Value::as_str) {
            Some("cuda_device_failed")=>Err("cuda_device_failed"),
            Some("cuda_unavailable") => Err("cuda_unavailable"),
            Some("runtime_missing") => Err("runtime_missing"),
            Some("backend_init_failed") => Err("backend_init_failed"),
            Some("inference_failed") => Err("inference_failed"),
            Some("invalid_request") => Err("invalid_request"),
            Some("semantic_inference_failed") => Err("semantic_inference_failed"),
            Some("semantic_requires_real_device") => Err("semantic_requires_real_device"),
            Some("invalid_embedding") => Err("invalid_embedding"),
            Some("semantic_dependencies_missing") => Err("semantic_dependencies_missing"),
            Some("model_revision_mismatch") => Err("model_revision_mismatch"),
            Some("model_missing") => Err("model_missing"),
            Some("model_hash_mismatch") => Err("model_hash_mismatch"),
            Some("out_of_memory") => Err("out_of_memory"),
            Some(_) => Err("protocol_error"),
            None => reply.get("result").filter(|value| value.is_object())
                .cloned().ok_or("protocol_error"),
        }
    }

    pub(super) fn shutdown(&mut self) -> bool {
        let acknowledged = self.request("shutdown", None, Duration::from_secs(2)).is_ok();
        let deadline = Instant::now() + Duration::from_secs(2);
        while self.alive() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        acknowledged && matches!(self.child.try_wait(), Ok(Some(status)) if status.success())
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if self.alive() {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
    }
}
