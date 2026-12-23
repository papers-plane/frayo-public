import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

type Backend = "mock" | "cpu" | "cuda";
type Status = "queued" | "running" | "completed" | "failed" | "cancelled";
type Task = {
  task_id: string;
  backend: Backend;
  status: Status;
  progress: number;
  cancellation_requested: boolean;
  error: string | null;
  result: { device: string | null; inference_ms: number | null } | null;
};
type Health = {
  status: "stopped" | "starting" | "ready" | "restarting" | "failed";
  backend: Backend | null;
  restarts: number;
  error: string | null;
  info: {
    gpu_name: string | null;
    worker_version: string;
    model_status: string;
    memory: { free_bytes: number; total_bytes: number } | null;
  } | null;
};

const healthLabels = {
  stopped: "已关闭", starting: "启动中", ready: "可用", restarting: "重启中", failed: "启动失败或重试耗尽",
};
const taskLabels: Record<Status, string> = {
  queued: "排队中", running: "运行中", completed: "已完成", failed: "失败", cancelled: "已取消",
};
const backendLabels: Record<Backend, string> = { mock: "Mock（模拟）", cpu: "CPU", cuda: "CUDA" };

export function AiWorker({ visible }: { visible: boolean }) {
  const [backend, setBackend] = useState<Backend>("mock");
  const [health, setHealth] = useState<Health>();
  const [task, setTask] = useState<Task>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const activeTask = task?.status === "queued" || task?.status === "running";
  const taskId = activeTask ? task.task_id : undefined;

  useEffect(() => {
    if (!visible) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await invoke<Health>("ai_worker_health");
        if (!live) return;
        setHealth(next);
        if (taskId) {
          const current = await invoke<Task>("ai_worker_task", { taskId });
          if (live) setTask((previous) => previous?.task_id === taskId ? current : previous);
        }
      } catch (reason) {
        if (live) setError(String(reason));
      } finally {
        if (live) timer = setTimeout(refresh, 300);
      }
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [visible, taskId]);

  async function action(run: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await run();
      setHealth(await invoke<Health>("ai_worker_health"));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  const stopped = health?.status === "stopped" || health?.status === "failed";
  return (
    <section className="sources" aria-labelledby="ai-heading">
      <div className="section-heading"><h2 id="ai-heading">本地 AI Worker</h2></div>
      <p>测试使用随机权重的小型 CNN。</p>
      <label>运行后端{" "}
        <select value={backend} disabled={!stopped || busy} onChange={(event) => setBackend(event.target.value as Backend)}>
          {Object.entries(backendLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <div className="source-actions">
        <button className="secondary-button" disabled={!stopped || busy}
          onClick={() => void action(() => invoke("ai_worker_start", { backend }))}>启动</button>
        <button className="secondary-button" disabled={!health || health.status === "stopped" || busy}
          onClick={() => void action(() => invoke("ai_worker_stop"))}>关闭</button>
        <button className="secondary-button" disabled={health?.status !== "ready" || busy || activeTask}
          onClick={() => void action(async () => {
            const submitted = await invoke<Task | null>("ai_worker_pick_image");
            if (submitted) setTask(submitted);
          })}>选择图片并测试</button>
      </div>
      {health && <p>{healthLabels[health.status]}{health.backend && " · " + backendLabels[health.backend]}
        {health.info?.gpu_name && " · " + health.info.gpu_name}
        {health.restarts > 0 && " · 重启 " + health.restarts + " 次"}
        {health.info && " · Worker " + health.info.worker_version + " · 模型 " + health.info.model_status}</p>}
      {health?.info?.memory && <p>显存可用 {Math.round(health.info.memory.free_bytes / 2 ** 20)} /
        {" "}{Math.round(health.info.memory.total_bytes / 2 ** 20)} MiB</p>}
      {task && <p>{backendLabels[task.backend]} · {task.cancellation_requested && activeTask ? "等待取消" : taskLabels[task.status]}
        {" · "}{task.progress}%{task.result?.inference_ms != null && " · " + task.result.inference_ms.toFixed(2) + " ms"}{" "}
        {activeTask && <button className="secondary-button" disabled={busy || task.cancellation_requested}
          onClick={() => void action(async () => setTask(await invoke<Task>("ai_worker_cancel", { taskId })))}>取消</button>}
      </p>}
      {(error || health?.error || task?.error) && <p className="error" role="alert">{error || health?.error || task?.error}</p>}
    </section>
  );
}
