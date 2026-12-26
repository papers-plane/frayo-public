mod process;

use chrono::{DateTime, Utc};
use process::Process;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime},
};

const TICK: Duration = Duration::from_millis(25);
const RPC_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_QUEUED: usize = 16;
const MAX_RECORDS: usize = 256;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Backend {
    Mock,
    Cpu,
    Cuda,
}

impl Backend {
    fn name(self) -> &'static str {
        match self {
            Self::Mock => "mock",
            Self::Cpu => "cpu",
            Self::Cuda => "cuda",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
}

impl Status {
    fn terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Cancelled)
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Task {
    task_id: String,
    task_type: &'static str,
    backend: Backend,
    status: Status,
    progress: u8,
    created_at: String,
    started_at: Option<String>,
    completed_at: Option<String>,
    cancellation_requested: bool,
    error: Option<&'static str>,
    result: Option<Value>,
}

fn timestamp() -> String {
    DateTime::<Utc>::from(SystemTime::now()).to_rfc3339()
}

impl Task {
    fn finish(&mut self, status: Status, error: Option<&'static str>, result: Option<Value>) {
        self.status = status;
        self.error = error;
        self.result = result;
        self.completed_at = Some(timestamp());
        if status == Status::Completed {
            self.progress = 100;
        }
    }
}

#[derive(Clone, Default, Serialize)]
pub struct Health {
    pub(crate) fallback_reason:Option<&'static str>,
    pub(crate) status: &'static str,
    backend: Option<Backend>,
    pid: Option<u32>,
    restarts: u8,
    error: Option<&'static str>,
    info: Option<Value>,
}

#[derive(Default)]
struct State {
    health: Health,
    tasks: VecDeque<Task>,
    queue: VecDeque<(String, Vec<u8>)>,
    semantic: Option<(Value,std::sync::mpsc::Sender<Result<Value,&'static str>>)>,
    stopping: bool,
    automatic:bool,
    resume_file: Option<PathBuf>,
}

#[derive(Default)]
pub struct Supervisor {
    state: Arc<Mutex<State>>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl State {
    fn preferred_backend(&self) -> Option<Backend> {
        let file = self.resume_file.as_ref()?;
        match std::fs::read_to_string(file).ok()?.trim() {
            "auto" | "cuda" => Some(Backend::Cuda),
            "cpu" => Some(Backend::Cpu),
            _ => None,
        }
    }

    fn running(&mut self, action: &str) {
        if let Some(info) = self.health.info.as_mut() {
            info["task_state"] = action.into();
        }
    }

    fn complete(&mut self, process: &mut Process, error: Option<&'static str>) {
        if let Some(info) = process.snapshot.take() {
            self.health.info = Some(info);
        }
        self.running("idle");
        self.health.error = error;
    }

    fn remember(&mut self, loaded: bool, backend: Backend) {
        let Some(file) = &self.resume_file else { return };
        let preference = if loaded && self.automatic { "auto" } else if loaded { backend.name() } else { "off" };
        if std::fs::write(file, preference).is_err() {
            self.health.error = Some("resume_write_failed");
        }
    }
}

impl Supervisor {
    pub fn with_profile(file: PathBuf) -> Self {
        let worker = Self::default();
        worker.state.lock().unwrap().resume_file = Some(file);
        worker
    }

    pub fn start(&self, python: PathBuf, script: PathBuf, backend: Backend) -> Result<(), &'static str> {
        self.start_selected(python,script,backend,false)
    }

    pub(crate) fn start_selected(&self,python:PathBuf,script:PathBuf,backend:Backend,automatic:bool)->Result<(),&'static str>{
        let mut handle = self.thread.lock().unwrap();
        if handle.as_ref().is_some_and(|thread| !thread.is_finished()) {
            return Err("worker_already_started");
        }
        if let Some(previous) = handle.take() {
            let _ = previous.join();
        }
        if !is_virtual_environment(&python) || !script.is_absolute()
            || !script.is_file()
        {
            self.state.lock().unwrap().health = Health {
                status: "failed", backend: Some(backend),
                error: Some("worker_runtime_not_configured"), ..Health::default()
            };
            return Err("worker_runtime_not_configured");
        }
        {
            let mut state = self.state.lock().unwrap();
            state.stopping = false;
            state.automatic=automatic && backend==Backend::Cuda;
            state.health = Health { status: "starting", backend: Some(backend), ..Health::default() };
        }
        let state = self.state.clone();
        *handle = Some(thread::spawn(move || supervise(&state, &python, &script, backend, automatic)));
        Ok(())
    }

    pub fn semantic(&self, request:Value)->Result<Value,&'static str>{
        let (reply,recv)=std::sync::mpsc::channel();
        {
            let mut state=self.state.lock().unwrap();
            if state.stopping || state.health.status!="ready" {return Err("worker_not_ready");}
            if state.health.backend==Some(Backend::Mock){return Err("semantic_requires_real_device");}
            if state.semantic.is_some(){return Err("worker_busy");}
            state.semantic=Some((request,reply));
        }
        recv.recv_timeout(Duration::from_secs(370)).map_err(|_|"worker_disconnected")?
    }

    pub fn health(&self) -> Health {
        let mut health = self.state.lock().unwrap().health.clone();
        if health.status.is_empty() {
            health.status = "stopped";
        }
        health
    }

    pub fn get(&self, id: &str) -> Result<Task, &'static str> {
        self.state.lock().unwrap().tasks.iter().find(|task| task.task_id == id)
            .cloned().ok_or("task_not_found")
    }

    pub fn submit(&self, pixels: Vec<u8>) -> Result<Task, &'static str> {
        let mut state = self.state.lock().unwrap();
        if state.stopping || state.health.status != "ready" {
            return Err("worker_not_ready");
        }
        if state.queue.len() >= MAX_QUEUED {
            return Err("queue_full");
        }
        if state.tasks.len() >= MAX_RECORDS {
            let old = state.tasks.iter().position(|task| task.status.terminal())
                .ok_or("task_history_full")?;
            state.tasks.remove(old);
        }
        let task = Task {
            task_id: uuid::Uuid::new_v4().to_string(),
            task_type: "synthetic_cnn",
            backend: state.health.backend.expect("ready worker has backend"),
            status: Status::Queued,
            progress: 0,
            created_at: timestamp(),
            started_at: None,
            completed_at: None,
            cancellation_requested: false,
            error: None,
            result: None,
        };
        state.queue.push_back((task.task_id.clone(), pixels));
        state.tasks.push_back(task.clone());
        Ok(task)
    }

    pub fn cancel(&self, id: &str) -> Result<Task, &'static str> {
        let mut state = self.state.lock().unwrap();
        let task = state.tasks.iter_mut().find(|task| task.task_id == id).ok_or("task_not_found")?;
        if !task.status.terminal() {
            task.cancellation_requested = true;
            if task.status == Status::Queued {
                task.finish(Status::Cancelled, None, None);
            }
        }
        let snapshot = task.clone();
        if snapshot.status == Status::Cancelled {
            state.queue.retain(|(queued, _)| queued != id);
        }
        Ok(snapshot)
    }

    pub fn stop(&self) {
        self.shutdown(false);
    }

    fn shutdown(&self, explicit: bool) {
        let mut handle = self.thread.lock().unwrap();
        {
            let mut state = self.state.lock().unwrap();
            state.stopping = true;
            state.semantic.take();
            state.queue.clear();
            for task in &mut state.tasks {
                if !task.status.terminal() {
                    task.cancellation_requested = true;
                    if task.status == Status::Queued {
                        task.finish(Status::Cancelled, None, None);
                    }
                }
            }
        }
        if let Some(thread) = handle.take() {
            let _ = thread.join();
        }
        let mut state = self.state.lock().unwrap();
        let backend = state.health.backend;
        state.health = Health { status: "stopped", ..Health::default() };
        if explicit {
            if let Some(backend) = backend {
                state.remember(false, backend);
            }
        }
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

fn prepare_restart(state: &Mutex<State>, restarts: u8, error: &'static str) -> bool {
    {
        let mut state = state.lock().unwrap();
        state.semantic.take();
        state.health.pid = None;
        state.health.error = Some(error);
        state.health.info = None;
        if restarts >= 3 || matches!(error, "runtime_missing" | "cuda_unavailable" | "backend_init_failed") {
            state.health.status = "failed";
            state.queue.clear();
            for task in &mut state.tasks {
                if task.status == Status::Queued {
                    task.finish(Status::Failed, Some("worker_unavailable"), None);
                }
            }
            return false;
        }
        state.health.status = "restarting";
    }
    for _ in 0..(4 << restarts) {
        if state.lock().unwrap().stopping {
            return false;
        }
        thread::sleep(TICK);
    }
    true
}

fn may_fallback(backend:Backend, automatic:bool, reason:&str)->bool{
    automatic && backend==Backend::Cuda && matches!(reason,"cuda_unavailable"|"cuda_device_failed"|"out_of_memory")
}

fn supervise(state: &Mutex<State>, python: &Path, script: &Path, mut backend: Backend, automatic:bool) {
    let mut fallback_reason=None;
    let mut restarts = 0;
    loop {
        if state.lock().unwrap().stopping {
            return;
        }
        let outcome = match Process::start(python, script, backend.name()) {
            Ok((mut process, info)) => {
                if info["backend"] != backend.name() {
                    Err("protocol_error")
                } else {
                    state.lock().unwrap().health = Health {
                        status: "ready",
                        fallback_reason,
                        backend: Some(backend),
                        pid: Some(process.pid()),
                        restarts,
                        info: Some(info),
                        error: None,
                    };
                    let resume = {
                        let s=state.lock().unwrap();
                        s.semantic.is_none() && (s.preferred_backend()==Some(backend)||fallback_reason.is_some())
                    };
                    serve(state, &mut process, backend, resume)
                }
            }
            Err(error) => Err(error),
        };
        let Err(error) = outcome else { return };
        if may_fallback(backend,automatic,error){
            backend=Backend::Cpu;
            fallback_reason=Some(error);
            let mut s=state.lock().unwrap();
            s.health=Health{status:"restarting",backend:Some(backend),fallback_reason,..Health::default()};
            continue;
        }
        if !prepare_restart(state, restarts, error) {
            return;
        }
        restarts += 1;
        state.lock().unwrap().health.restarts = restarts;
    }
}

fn serve(state: &Mutex<State>, process: &mut Process, backend: Backend, mut resume: bool) -> Result<(), &'static str> {
    let mut info_at = Instant::now();
    loop {
        if state.lock().unwrap().stopping {
            process.shutdown();
            return Ok(());
        }
        if !process.alive() {
            return Err("worker_exited");
        }
        let semantic = if std::mem::take(&mut resume) {
            Some((serde_json::json!({"action":"load"}), None))
        } else {
            state.lock().unwrap().semantic.take().map(|(req, tx)| (req, Some(tx)))
        };
        if let Some((mut request, reply)) = semantic {
            let action = request["action"].as_str().unwrap_or("semantic").to_owned();
            state.lock().unwrap().running(&action);
            request["method"] = "semantic".into();
            let result = process.call(request.clone(), Duration::from_secs(180)).and_then(|value| {
                let device = if backend == Backend::Cuda { "cuda:0" } else { "cpu" };
                let snapshot = process.snapshot.as_ref().ok_or("protocol_error")?;
                if value["backend"] != backend.name() || value["device"] != device
                    || snapshot["backend"] != backend.name() || snapshot["device"] != device
                    || snapshot["semantic_loaded"] != value["loaded"]
                    || snapshot["semantic_precision"] != value["precision"]
                    || value["space"] != crate::semantic::SPACE
                    || (value["loaded"] == true && (snapshot["semantic_space"] != value["space"]
                        || snapshot["semantic_device"] != device || snapshot["semantic_dimension"] != 768))
                {
                    return Err("protocol_error");
                }
                Ok(value)
            });
            let error = result.as_ref().err().copied();
            {
                let mut state = state.lock().unwrap();
                // Retry the exact uncommitted RPC once in a fresh CPU process.
                // The index writer sees only one response, so checkpoints stay intact.
                if let Some(reason)=error.filter(|e|may_fallback(backend,state.automatic,e)){
                    if !state.stopping && state.semantic.is_none(){
                        state.health.status="restarting";
                        if let Some(tx)=reply{state.semantic=Some((request,tx));}
                        return Err(reason);
                    }
                }
                let was_loaded = state.health.info.as_ref().is_some_and(|i| i["semantic_loaded"] == true);
                state.complete(process, error);
                if let Ok(value) = &result {
                    let loaded = value["loaded"] == true;
                    if was_loaded != loaded || action == "unload" {
                        state.remember(loaded, backend);
                    }
                }
            }
            info_at = Instant::now();
            if let Some(reply) = reply {
                let _ = reply.send(result);
            }
            if let Some(e @ ("protocol_error" | "worker_disconnected" | "worker_timeout")) = error {
                return Err(e);
            }
            continue;
        }
        let job = {
            let mut state = state.lock().unwrap();
            let job = state.queue.pop_front();
            if let Some((id, _)) = &job {
                let task = state.tasks.iter_mut().find(|task| task.task_id == *id).unwrap();
                task.status = Status::Running;
                task.started_at = Some(timestamp());
                task.progress = 25;
                state.running("infer");
            }
            job
        };
        if let Some((id, pixels)) = job {
            let result = process.request("infer", Some(pixels), RPC_TIMEOUT).and_then(|result| {
                let expected = match backend {
                    Backend::Mock => Value::Null,
                    Backend::Cpu => Value::from("cpu"),
                    Backend::Cuda => Value::from("cuda:0"),
                };
                if result["backend"] != backend.name() || result["device"] != expected {
                    return Err("protocol_error");
                }
                Ok(result)
            });
            let mut state = state.lock().unwrap();
            state.complete(process, result.as_ref().err().copied());
            let task = state.tasks.iter_mut().find(|task| task.task_id == id).unwrap();
            let failure = result.as_ref().err().copied();
            if task.cancellation_requested {
                task.finish(Status::Cancelled, None, None);
            } else if let Ok(result) = result {
                task.finish(Status::Completed, None, Some(result));
            } else {
                task.finish(Status::Failed, failure, None);
            }
            if let Some(error) = failure {
                if !matches!(error, "inference_failed" | "invalid_request") {
                    return Err(error);
                }
            }
        } else {
            if info_at.elapsed() >= Duration::from_secs(5) {
                let info = process.request("info", None, RPC_TIMEOUT)?;
                if info["backend"] != backend.name() {
                    return Err("protocol_error");
                }
                state.lock().unwrap().health.info = Some(info);
                info_at = Instant::now();
            }
            thread::sleep(TICK);
        }
    }
}

mod desktop_api;
pub use desktop_api::*;

fn is_virtual_environment(python: &Path) -> bool {
    python.is_absolute() && python.is_file() && python.parent().and_then(Path::parent)
        .is_some_and(|root| root.join("pyvenv.cfg").is_file() ||
            (python.ends_with("runtime/python.exe") && root.join("runtime/python312._pth").is_file()))
}

#[cfg(test)]
mod tests;
