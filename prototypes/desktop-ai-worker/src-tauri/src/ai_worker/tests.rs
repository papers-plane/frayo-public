use super::{desktop_api::{read_image, runtime_paths}, Backend, Status, Supervisor, Task};
use std::{fs, path::Path, time::{Duration, Instant}};

fn wait_for<T>(mut condition: impl FnMut() -> Option<T>) -> T {
    let until = Instant::now() + Duration::from_secs(45);
    loop {
        if let Some(result) = condition() {
            return result;
        }
        assert!(Instant::now() < until, "timed out waiting for worker");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn ready(worker: &Supervisor) {
    wait_for(|| {
        let health = worker.health();
        assert_ne!(health.status, "failed", "{:?}", health.error);
        (health.status == "ready").then_some(())
    });
}

fn terminal(worker: &Supervisor, task: &Task) -> Task {
    wait_for(|| {
        let snapshot = worker.get(&task.task_id).unwrap();
        snapshot.status.terminal().then_some(snapshot)
    })
}

fn fixture(path: &Path) -> Vec<u8> {
    image::RgbImage::from_fn(160, 96, |x, y| image::Rgb([x as u8, y as u8, 42]))
        .save(path).unwrap();
    let original = fs::read(path).unwrap();
    let rgb = read_image(path).unwrap();
    assert_eq!(original, fs::read(path).unwrap());
    assert_eq!(rgb.len(), 128 * 128 * 3);
    rgb
}

fn run_backend(backend: Backend) {
    let temp = tempfile::tempdir().unwrap();
    let (python, script) = runtime_paths();
    let worker = Supervisor::default();
    assert_eq!(worker.health().status, "stopped");
    assert_eq!(worker.submit(vec![]).unwrap_err(), "worker_not_ready");
    worker.start(python, script, backend).unwrap();
    ready(&worker);
    let health = worker.health();
    let info = health.info.unwrap();
    assert_eq!(info["backend"], backend.name());
    assert!(!info["python"].as_str().unwrap().is_empty());
    assert!(health.pid.is_some());
    let rgb = fixture(&temp.path().join("synthetic.png"));
    let submitted = worker.submit(rgb.clone()).unwrap();
    assert_eq!(submitted.status, Status::Queued);
    assert_eq!(submitted.progress, 0);
    let cancellation = worker.submit(vec![42; 128 * 128 * 3]).unwrap();
    worker.cancel(&cancellation.task_id).unwrap();
    assert_eq!(terminal(&worker, &cancellation).status, Status::Cancelled);
    let task = terminal(&worker, &submitted);
    assert_eq!(task.status, Status::Completed, "{:?}", task.error);
    assert!(task.started_at.is_some() && task.completed_at.is_some());
    assert_eq!(task.progress, 100);
    let result = task.result.unwrap();
    assert_eq!(result["backend"], backend.name());
    let scores = result["scores"].as_array().unwrap();
    assert_eq!(scores.len(), 8);
    let total: f64 = scores.iter().map(|value| value.as_f64().unwrap()).sum();
    assert!((total - 1.0).abs() < 1e-5);
    match backend {
        Backend::Mock => {
            assert!(result["device"].is_null());
            assert!(result["memory"].is_null());
        }
        Backend::Cpu => {
            assert_eq!(result["device"], "cpu");
            assert!(result["memory"].is_null());
            assert_eq!(worker.health().info.unwrap()["model_status"], "loaded");
        }
        Backend::Cuda => {
            assert_eq!(info["gpu_name"], "NVIDIA GeForce RTX 4080");
            assert_eq!(info["cuda_runtime"], "12.8");
            assert_eq!(result["device"], "cuda:0");
            let memory = &result["memory"];
            assert!(memory["total_bytes"].as_u64().unwrap() > 0);
            assert!(memory["free_bytes"].as_u64().unwrap() > 0);
            assert!(memory["peak_allocated_bytes"].as_u64().unwrap() > 0);
            assert!(memory["peak_reserved_bytes"].as_u64().unwrap() >= memory["peak_allocated_bytes"].as_u64().unwrap());
            let followup = worker.submit(rgb).unwrap();
            let followup = terminal(&worker, &followup);
            assert_eq!(followup.status, Status::Completed);
            let followup = followup.result.unwrap();
            assert_eq!(followup["device"], "cuda:0");
            assert_eq!(followup["scores"], result["scores"]);
            println!("CUDA P1 evidence: {}", serde_json::json!({
                "info": info, "first": result, "resident_model": followup,
            }));
        }
    }
    let invalid = worker.submit(vec![1]).unwrap();
    let invalid = terminal(&worker, &invalid);
    assert_eq!(invalid.status, Status::Failed);
    assert_eq!(invalid.error, Some("invalid_request"));
    assert_eq!(worker.health().status, "ready");
    assert_eq!(worker.get("unknown").unwrap_err(), "task_not_found");
    fs::write(temp.path().join("invalid.png"), b"invalid").unwrap();
    assert_eq!(read_image(&temp.path().join("invalid.png")).unwrap_err(), "image_decode_failed");
    worker.stop();
    assert_eq!(worker.health().status, "stopped");
    assert!(worker.health().pid.is_none());
    assert_eq!(worker.get(&submitted.task_id).unwrap().status, Status::Completed);
}

#[test]
fn mock_lifecycle_and_errors() {
    run_backend(Backend::Mock);
}

#[test]
fn cpu_native_inference() {
    run_backend(Backend::Cpu);
}

#[test]
#[ignore = "requires RTX 4080 and the cu128 Python environment"]
fn cuda_rtx4080_inference_and_memory() {
    run_backend(Backend::Cuda);
}

#[test]
fn cancellation_and_worker_crash_preserve_queue() {
    let (python, _) = runtime_paths();
    let temp = tempfile::tempdir().unwrap();
    let script = temp.path().join("controlled_worker.py");
    fs::write(&script, r#"
import json, os, pathlib, time
import sys
gate = pathlib.Path(__file__).with_name("release")
print(json.dumps({"v": 1, "id": 0, "result": {"backend": "mock"}}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    method = request["method"]
    if method == "infer":
        while not gate.exists():
            time.sleep(0.01)
        if request["rgb"][0] == 1:
            os._exit(19)
    print(json.dumps({"v": 1, "id": request["id"], "result": {"backend": "mock", "device": None}}), flush=True)
    if method == "shutdown":
        break
"#).unwrap();
    let worker = Supervisor::default();
    worker.start(python, script, Backend::Mock).unwrap();
    ready(&worker);
    let pid = worker.health().pid;
    let running = worker.submit(vec![0]).unwrap();
    wait_for(|| {
        let task = worker.get(&running.task_id).unwrap();
        (task.status == Status::Running).then(|| assert_eq!(task.progress, 25))
    });
    let queued = worker.submit(vec![0]).unwrap();
    assert_eq!(worker.cancel(&queued.task_id).unwrap().status, Status::Cancelled);
    assert!(worker.cancel(&running.task_id).unwrap().cancellation_requested);
    let crash = worker.submit(vec![1]).unwrap();
    let survivor = worker.submit(vec![0]).unwrap();
    fs::write(temp.path().join("release"), "").unwrap();
    assert_eq!(terminal(&worker, &running).status, Status::Cancelled);
    let interrupted = terminal(&worker, &crash);
    assert_eq!(interrupted.status, Status::Failed);
    assert_eq!(interrupted.error, Some("worker_disconnected"));
    assert_eq!(terminal(&worker, &survivor).status, Status::Completed);
    assert_ne!(worker.health().pid, pid);
    assert_eq!(worker.health().restarts, 1);
    worker.stop();
}

#[test]
fn unavailable_cuda_is_explicit_and_never_restarts_into_cpu() {
    let (python, _) = runtime_paths();
    let temp = tempfile::tempdir().unwrap();
    let script = temp.path().join("unavailable.py");
    fs::write(&script, r#"print('{"v":1,"id":0,"error":"cuda_unavailable"}', flush=True)"#).unwrap();
    let worker = Supervisor::default();
    worker.start(python, script, Backend::Cuda).unwrap();
    let health = wait_for(|| {
        let health = worker.health();
        (health.status == "failed").then_some(health)
    });
    assert_eq!(health.backend, Some(Backend::Cuda));
    assert_eq!(health.error, Some("cuda_unavailable"));
    assert_eq!(health.restarts, 0);
    assert_eq!(worker.submit(vec![]).unwrap_err(), "worker_not_ready");
}

#[test]
fn python_process_shutdown_acknowledges_and_exits_cleanly() {
    let (python, script) = runtime_paths();
    let (mut process, info) = super::Process::start(&python, &script, "mock").unwrap();
    assert_eq!(info["model_status"], "simulated");
    assert!(process.shutdown());
    assert!(!process.alive());
}

#[test]
fn explicit_stop_clears_profile_but_exit_preserves_it() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("ai-resume");
    let worker = Supervisor::with_profile(file.clone());
    {
        let mut state = worker.state.lock().unwrap();
        state.health.backend = Some(Backend::Cuda);
        state.remember(true, Backend::Cuda);
    }
    worker.stop();
    assert_eq!(fs::read_to_string(&file).unwrap(), "cuda");
    worker.state.lock().unwrap().health.backend = Some(Backend::Cuda);
    worker.shutdown(true);
    assert_eq!(fs::read_to_string(&file).unwrap(), "off");
}

#[test]
#[ignore = "requires pinned local SigLIP and RTX 4080"]
fn siglip_cuda_health_and_resume() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::json;

    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("ai-resume");
    let (python, script) = runtime_paths();
    for cycle in 0..2 {
        let worker = Supervisor::with_profile(file.clone());
        worker.start(python.clone(), script.clone(), Backend::Cuda).unwrap();
        ready(&worker);
        if cycle == 0 {
            worker.semantic(json!({"action":"load"})).unwrap();
        } else {
            wait_for(|| {
                let h = worker.health();
                assert_eq!(h.error, None);
                (h.info?["semantic_loaded"] == true).then_some(())
            });
        }
        let info = worker.health().info.unwrap();
        assert_eq!(info["model_id"], "google/siglip-base-patch16-224");
        assert_eq!(info["semantic_revision"], "7fd15f0689c79d79e38b1c2e2e2370a7bf2761ed");
        assert_eq!(info["semantic_space"], crate::semantic::SPACE);
        assert_eq!(info["semantic_dimension"], 768);
        assert_eq!(info["semantic_precision"], "torch.float16");
        assert_eq!(info["semantic_device"], "cuda:0");
        assert_eq!(info["gpu_name"], "NVIDIA GeForce RTX 4080");
        assert_eq!(info["task_state"], "idle");
        assert!(info["memory"]["allocated_bytes"].as_u64().unwrap() > 0);
        println!("cycle {cycle} {info}");
        let images: Vec<_> = (0..4).map(|v| STANDARD.encode(vec![v; 224*224*3])).collect();
        let output = worker.semantic(json!({"action":"images", "images":images})).unwrap();
        assert_eq!(output["vectors"].as_array().unwrap().len(), 4);
        assert_eq!(worker.health().info.unwrap()["memory"], output["memory"]);
        worker.semantic(json!({"action":"unload"})).unwrap();
        let unloaded = worker.health().info.unwrap();
        assert_eq!(unloaded["semantic_loaded"], false);
        assert!(unloaded["semantic_precision"].is_null());
        assert!(unloaded["semantic_space"].is_null());
        assert_eq!(fs::read_to_string(&file).unwrap(), "off");
        if cycle == 0 {
            worker.semantic(json!({"action":"load"})).unwrap();
        }
        worker.stop();
    }
}

#[test]
#[ignore = "requires the pinned local SigLIP environment"]
fn verify_settings_runs_local_text_inference() {
    let (python, script) = runtime_paths();
    let (backend, device) = if std::env::var_os("FRAYO_VERIFY_CUDA").is_some() {
        (Backend::Cuda, "cuda:0")
    } else {
        (Backend::Cpu, "cpu")
    };
    let worker = Supervisor::default();
    assert_eq!(super::desktop_api::verify_worker(&worker), Err("worker_not_ready"));
    worker.start(python, script, backend).unwrap();
    ready(&worker);
    assert_eq!(super::desktop_api::verify_worker(&worker).unwrap(), device);
    let info = worker.health().info.unwrap();
    assert_eq!(info["semantic_device"], device);
    assert_eq!(info["semantic_loaded"], true);
    println!("verified backend={device} python={} torch={} cuda={} semantic_revision={} gpu={}",
        info["python"], info["torch"], info["cuda_runtime"], info["semantic_revision"], info["gpu_name"]);
    worker.stop();
}

#[test]
#[ignore = "requires torch and semantic dependencies, uses no real weights"]
fn isolated_runtime_faults() {
    let temp = tempfile::tempdir().unwrap();
    let (python, script) = runtime_paths();
    let wrapper = temp.path().join("isolated.py");
    fs::write(&wrapper, format!(r#"import os, runpy, pathlib
os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
os.environ["FRAYO_MODEL_DIR"] = str(pathlib.Path(__file__).parent)
runpy.run_path({}, run_name="__main__")
"#, serde_json::json!(script))).unwrap();
    let worker = Supervisor::default();
    worker.start(python.clone(), wrapper.clone(), Backend::Cuda).unwrap();
    wait_for(|| (worker.health().status == "failed").then_some(()));
    assert_eq!(worker.health().error, Some("cuda_unavailable"));
    assert_eq!(worker.health().backend, Some(Backend::Cuda));
    worker.stop();
    worker.start(python, wrapper, Backend::Cpu).unwrap();
    ready(&worker);
    for (file, code) in [
        (None, "model_missing"),
        (Some("model.safetensors"), "model_hash_mismatch"),
        (Some("REVISION"), "model_revision_mismatch"),
    ] {
        if let Some(name) = file {
            fs::write(temp.path().join(name), b"invalid").unwrap();
        }
        let err = worker.semantic(serde_json::json!({"action":"load"})).unwrap_err();
        assert_eq!(err, code);
        let health = worker.health();
        assert_eq!(health.error, Some(code));
        let info = health.info.unwrap();
        assert_eq!(info["last_error"], code);
        assert_eq!(info["task_state"], "idle");
        assert_eq!(info["semantic_loaded"], false);
        assert_eq!(info["device"], "cpu");
        assert!(info["memory"].is_null());
    }
}

#[test]
fn fallback_contract_only_for_automatic_device_errors() {
    for reason in ["cuda_unavailable","out_of_memory","cuda_device_failed"] {
        assert!(super::may_fallback(Backend::Cuda,true,reason));
        assert!(!super::may_fallback(Backend::Cuda,false,reason));
        assert!(!super::may_fallback(Backend::Cpu,true,reason));
    }
    for reason in ["invalid_request","runtime_missing","model_hash_mismatch","model_missing","model_revision_mismatch","invalid_embedding","backend_init_failed","permission_denied","semantic_inference_failed","semantic_dependencies_missing"] {
        assert!(!super::may_fallback(Backend::Cuda,true,reason));
    }
}

#[test]
#[ignore="requires isolated Python to simulate device errors over the real worker protocol"]
fn simulated_cuda_retry_keeps_uncommitted_request() {
    let python=std::path::PathBuf::from(std::env::var_os("FRAYO_QA_SIM_PYTHON").unwrap());
    let temp=tempfile::tempdir().unwrap();
    let script=temp.path().join("stub.py");
    fs::write(&script,r#"
import sys,json
backend=sys.argv[-1]
def emit(i,**fields):
    print(json.dumps(dict(v=1,id=i,**fields)),flush=True)
emit(0,result=dict(backend=backend))
for line in sys.stdin:
    req=json.loads(line)
    i=req["id"]
    if req["method"]=="shutdown":
        emit(i,result={})
        break
    if backend=="cuda":
        emit(i,error=req["fault"])
        continue
    state=dict(backend="cpu",device="cpu",semantic_loaded=False)
    emit(i,health=state,result=dict(backend="cpu",device="cpu",loaded=False,marker=req["marker"],space="google/siglip-base-patch16-224@7fd15f0689c79d79e38b1c2e2e2370a7bf2761ed/rgb224-bicubic-v1"))
"#).unwrap();
    for (automatic,fault,retry) in [(true,"out_of_memory",true),(true,"cuda_device_failed",true),(false,"out_of_memory",false),(true,"model_hash_mismatch",false)] {
        let worker=Supervisor::default();
        worker.start_selected(python.clone(),script.clone(),Backend::Cuda,automatic).unwrap();
        ready(&worker);
        let result=worker.semantic(serde_json::json!({"action":"images","fault":fault,"marker":"batch-17"}));
        if retry {
            assert_eq!(result.unwrap()["marker"],"batch-17");
            assert_eq!(worker.health().backend,Some(Backend::Cpu));
            assert_eq!(worker.health().fallback_reason,Some(fault));
        }else{
            assert_eq!(result.unwrap_err(),fault);
            assert_eq!(worker.health().backend,Some(Backend::Cuda));
        }
        worker.stop();
    }
}
