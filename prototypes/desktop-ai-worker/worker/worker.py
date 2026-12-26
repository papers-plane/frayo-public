"""Local inference child. Only inherited pipes carry requests and responses."""

import os
import runpy
from pathlib import Path
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")

if os.environ.get("LOCALAPPDATA"):
    cache = Path(os.environ["LOCALAPPDATA"]) / "FRAYO/AI/cache"
    os.environ.update(HF_HOME=str(cache / "huggingface"), TORCH_HOME=str(cache / "torch"))

import argparse
import array
import json
import platform
import sys
import time

VERSION = 1
SIZE = 128
MAX_REQUEST = 2 * 1024 * 1024
MODEL = "random-cnn-v1"
SEMANTIC = runpy.run_path(str(Path(__file__).with_name("semantic.py")))


def cuda_failure(exc):
    # Narrow CUDA device failures only. Never retry generic execution, input,
    # dependency, permission, or model integrity failures on a different device.
    if not isinstance(exc, RuntimeError):
        return False
    return str(exc).lower().startswith((
        "cuda error: no kernel image is available",
        "cuda error: invalid device ordinal",
        "cuda error: initialization error",
        "cuda error: cuda-capable device(s) is/are busy or unavailable",
        "cuda driver version is insufficient",
        "found no nvidia driver",
    ))


class Backend:
    def __init__(self, name):
        self.name = name
        self.last_error = None
        self.task = "idle"
        self.model = None
        self.torch = None
        self.semantic = None
        self.device = None
        if name != "mock":
            import torch

            self.torch = torch
            if name == "cuda" and not torch.cuda.is_available():
                raise RuntimeError("cuda_unavailable")
            self.device = torch.device("cuda:0" if name == "cuda" else "cpu")
            if name == "cpu":
                torch.set_num_threads(2)
            else:
                torch.cuda.get_device_properties(self.device)

    def memory(self):
        if self.name != "cuda":
            return None
        cuda = self.torch.cuda
        free, total = cuda.mem_get_info(self.device)
        return {
            "free_bytes": free,
            "allocated_bytes": cuda.memory_allocated(self.device),
            "reserved_bytes": cuda.memory_reserved(self.device),
            "total_bytes": total,
            "peak_allocated_bytes": cuda.max_memory_allocated(self.device),
            "peak_reserved_bytes": cuda.max_memory_reserved(self.device),
        }

    def info(self):
        loaded = self.semantic is not None and self.semantic.model is not None
        parameter = next(self.semantic.model.parameters()) if loaded else None
        cuda_name = None
        capability = None
        if self.name == "cuda":
            cuda_name = self.torch.cuda.get_device_name(self.device)
            capability = self.torch.cuda.get_device_capability(self.device)
        return {
            "backend": self.name,
            "device": str(self.device) if self.device else None,
            "gpu_name": cuda_name,
            "gpu_capability": capability,
            "cpu_name": platform.processor() or platform.machine(),
            "python": platform.python_version(),
            "worker_version": "0.1.0",
            "torch": self.torch.__version__ if self.torch else None,
            "cuda_runtime": self.torch.version.cuda if self.name == "cuda" else None,
            "cudnn": self.torch.backends.cudnn.version() if self.name == "cuda" else None,
            "model_id": SEMANTIC["MODEL"] if loaded else MODEL,
            "semantic_model": SEMANTIC["MODEL"],
            "semantic_revision": SEMANTIC["REVISION"],
            "semantic_dimension": 768,
            "semantic_device": str(parameter.device) if loaded else None,
            "semantic_space": self.semantic.space if loaded else None,
            "semantic_precision": str(parameter.dtype) if loaded else None,
            "semantic_loaded": loaded,
            "semantic_availability": "simulated" if self.name == "mock" else (
                "loaded" if loaded else SEMANTIC["model_availability"]()
            ),
            "translation_available": self.name != "mock" and SEMANTIC["translation_available"](),
            "task_state": self.task,
            "last_error": self.last_error,
            "model_status": "simulated" if self.name == "mock" else (
                "loaded" if self.model is not None or self.semantic and self.semantic.model is not None else "unloaded"
            ),
            "memory": self.memory(),
        }

    def infer(self, pixels):
        if self.name == "mock":
            return {"backend": "mock", "device": None, "scores": [0.125] * 8,
                    "inference_ms": None, "memory": None, "model_id": MODEL}

        torch = self.torch
        if self.model is None:
            with torch.random.fork_rng(devices=[]):
                torch.random.default_generator.manual_seed(17)
                self.model = torch.nn.Sequential(
                    torch.nn.Conv2d(3, 8, 3, padding=1),
                    torch.nn.ReLU(),
                    torch.nn.Conv2d(8, 16, 3, padding=1),
                    torch.nn.ReLU(),
                    torch.nn.AdaptiveAvgPool2d(1),
                    torch.nn.Flatten(),
                    torch.nn.Linear(16, 8),
                ).eval().to(self.device)

        with torch.inference_mode():
            tensor = torch.frombuffer(array.array("B", pixels), dtype=torch.uint8)
            tensor = tensor.reshape(SIZE, SIZE, 3).permute(2, 0, 1).unsqueeze(0)
            tensor = tensor.to(device=self.device, dtype=torch.float32).div_(127.5).sub_(1)
            if self.name == "cuda":
                torch.cuda.synchronize(self.device)
                torch.cuda.reset_peak_memory_stats(self.device)
                start = torch.cuda.Event(enable_timing=True)
                stop = torch.cuda.Event(enable_timing=True)
                start.record()
                result = self.model(tensor).softmax(dim=1)
                stop.record()
                stop.synchronize()
                elapsed_ms = start.elapsed_time(stop)
            else:
                begin = time.perf_counter()
                result = self.model(tensor).softmax(dim=1)
                elapsed_ms = (time.perf_counter() - begin) * 1000
            if result.device != self.device:
                raise RuntimeError("unexpected_device")
            return {"backend": self.name, "device": str(result.device),
                    "scores": result[0].tolist(), "inference_ms": elapsed_ms,
                    "memory": self.memory(), "model_id": MODEL}


def emit(request_id, **payload):
    print(json.dumps({"v": VERSION, "id": request_id, **payload}, allow_nan=False), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--backend", required=True, choices=("mock", "cpu", "cuda"))
    args = parser.parse_args()
    runtime = Path(sys.executable).parent
    isolated = (sys.flags.isolated and runtime.name == "runtime"
                and (runtime / "python312._pth").is_file()
                and (runtime.parent / ".frayo-managed").is_file())
    if sys.prefix == sys.base_prefix and not isolated:
        emit(0, error="runtime_missing")
        return 1
    try:
        backend = Backend(args.backend)
        emit(0, result=backend.info())
    except ModuleNotFoundError:
        emit(0, error="runtime_missing")
        return 1
    except Exception as exc:
        code = "cuda_unavailable" if str(exc) == "cuda_unavailable" else "backend_init_failed"
        if args.backend == "cuda" and cuda_failure(exc):
            code = "cuda_device_failed"
        emit(0, error=code)
        return 1

    def complete(request_id, *, result=None, error=None):
        backend.task = "idle"
        if error:
            backend.last_error = error
        payload = {"error": error} if error else {"result": result}
        health = backend.info()
        if result is not None:
            # Temporary inference tensors have gone out of scope. Sample once for both views.
            result["memory"] = health["memory"]
        emit(request_id, health=health, **payload)

    while line := sys.stdin.buffer.readline(MAX_REQUEST + 1):
        if len(line) > MAX_REQUEST or not line.endswith(b"\n"):
            return 2
        request_id = None
        try:
            request = json.loads(line)
            request_id = request["id"]
            if request["v"] != VERSION or type(request_id) is not int:
                raise ValueError
            action = request["method"]
            if action == "shutdown":
                emit(request_id, result={})
                return 0
            if action == "info":
                emit(request_id, result=backend.info())
                continue
            elif action == "semantic":
                backend.task = request["action"]
                try:
                    if backend.semantic is None:
                        encoder = SEMANTIC["Encoder"]
                        backend.semantic = encoder(backend)
                    result = backend.semantic.execute(request["action"], request)
                except Exception as exc:
                    code = str(exc)
                    if isinstance(exc, ImportError):
                        code = "semantic_dependencies_missing"
                    elif backend.torch and isinstance(exc, backend.torch.OutOfMemoryError):
                        code = "out_of_memory"
                    elif backend.name == "cuda" and cuda_failure(exc):
                        code = "cuda_device_failed"
                    elif code not in ("model_missing","model_hash_mismatch","model_revision_mismatch","semantic_requires_real_device","invalid_embedding"):
                        code = "semantic_inference_failed"
                    complete(request_id, error=code)
                    continue
            elif action == "infer":
                backend.task = "infer"
                pixels = request["rgb"]
                if not isinstance(pixels, list) or len(pixels) != SIZE * SIZE * 3:
                    raise ValueError
                try:
                    result = backend.infer(pixels)
                except (TypeError, ValueError, OverflowError):
                    raise ValueError from None
                except Exception:
                    complete(request_id, error="inference_failed")
                    continue
            else:
                complete(request_id, error="unknown_method")
                continue
            complete(request_id, result=result)
        except (TypeError, KeyError, ValueError):
            complete(request_id, error="invalid_request")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
