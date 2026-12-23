import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { aiMessage, indexActive, type LibraryAiStatus } from "../libraryAi";
import { modelIssue, type Health } from "./Assistant";

type Configuration = {
  runtimeFound: boolean;
  workerFound: boolean;
  runtime?: string | null;
  modelDirectory?: string | null;
  modelFreeBytes?: number | null;
};

const workerStatus: Record<string, string> = {
  ready: "运行时已启动",
  stopped: "运行时未启动",
  starting: "正在检测设备并启动运行时…",
  restarting: "正在恢复运行时…",
  failed: "运行时启动失败",
};

export function AiSetupSettings({ library }: { library?: string }) {
  const [configuration, setConfiguration] = useState<Configuration>();
  const [health, setHealth] = useState<Health>();
  const [stats, setStats] = useState<LibraryAiStatus>();
  const [backend, setBackend] = useState("cpu");
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState("");
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    setStats(undefined);
    void invoke<Configuration>("ai_worker_configuration").then((data) => {
      if (active) setConfiguration(data);
    }, (reason: unknown) => {
      if (active) setError(aiMessage(String(reason)));
    });
    async function poll() {
      try {
        const current = await invoke<Health>("ai_worker_health");
        if (active) setHealth(current);
        if (library) {
          const progress = await invoke<LibraryAiStatus>("semantic_library", { library, request: { op: "status" } });
          if (active) setStats(progress);
        }
        if (active) setPollError("");
      } catch (reason) {
        if (active) setPollError(aiMessage(String(reason)));
      } finally {
        if (active) timer = setTimeout(poll, 1500);
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [library]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setVerified("");
    try {
      await action();
      setHealth(await invoke<Health>("ai_worker_health"));
    } catch (reason) {
      setError(aiMessage(String(reason)));
    } finally {
      setBusy(false);
    }
  }

  const running = health?.status === "ready";
  const launching = health?.status === "starting" || health?.status === "restarting";
  const indexing = indexActive(stats) || stats?.workerBusy;
  const issue = modelIssue(health);
  const info = health?.info;
  const mock = health?.backend === "mock";
  const verifiedHere = verified && running && info?.semantic_loaded && info.semantic_device === verified;

  return (
    <>
      <p>本地 AI 可为照片建立内容索引。还可以随时离线导入、选片及编辑影集。</p>
      <div className="note">
        <p role="status">{workerStatus[health?.status ?? ""] ?? "正在读取 AI 状态…"}</p>
        {configuration && <>
          <p>{configuration.runtimeFound ? "已找到本地 AI 环境" : "未找到本地 AI 环境"}</p>
          {!configuration.workerFound && <p role="alert">应用缺少 AI 组件，请使用 FRAYO 安装程序修复。</p>}
        </>}
        {info && <>
          <p>{[mock ? "Mock 模拟" : info.device === "cpu" ? "CPU-only" : info.device,
            info.gpu_name || info.cpu_name, info.python && `Python ${info.python}`,
            info.torch && `PyTorch ${info.torch}`, info.cuda_runtime && `CUDA ${info.cuda_runtime}`].filter(Boolean).join(" · ")}</p>
          <p>{mock ? "当前为模拟环境" : issue || (info.semantic_loaded ? "SigLIP 已加载"
            : info.semantic_availability === "files_present" ? "已找到 SigLIP，等待校验和加载" : "SigLIP 尚未加载")}</p>
        </>}
        {library && <p>{stats
          ? `当前图库索引 ${stats.processed} / ${stats.total} · ${aiMessage(stats.state)}`
          : "正在读取当前图库的索引…"}</p>}
      </div>
      <div className="row">
        {!running && !launching && <>
          <label>运行设备 <select value={backend} disabled={busy} onChange={(event) => setBackend(event.target.value)}>
            <option value="cpu">CPU</option>
            <option value="cuda">NVIDIA GPU · CUDA</option>
          </select></label>
          <button disabled={busy || !health || !configuration?.runtimeFound || !configuration.workerFound}
            onClick={() => run(() => invoke("ai_worker_start", { backend }))}>检测并启动 AI</button>
        </>}
        {running && !mock && <button disabled={busy || indexing}
          onClick={() => run(async () => setVerified(await invoke<string>("ai_worker_verify")))}>
          校验模型并试运行
        </button>}
        {(running || launching) && <button disabled={busy || indexing || (library != null && !stats)}
          onClick={() => run(() => invoke("ai_worker_stop"))}>停止 AI</button>}
      </div>
      {verifiedHere && <p role="status">本地文本推理成功 · {verified === "cpu" ? "CPU-only" : verified}</p>}
      {(error || pollError || health?.error) && <p role="alert">{error || pollError || aiMessage(health!.error!)}</p>}
      <details open={configuration?.runtimeFound === false || undefined}>
        <summary>AI 配置说明</summary>
        <p>已有 FRAYO AI 环境可直接检测。缺少运行时或模型时，请维护者按本次预览的 AI 环境说明准备文件，然后重新打开设置试运行。模型校验和试运行在本机完成。</p>
        {configuration?.runtime && <p>运行时位置 <code>{configuration.runtime}</code></p>}
        {configuration?.modelDirectory && <p>模型目录 <code>{configuration.modelDirectory}</code></p>}
        <p>SigLIP 权重约 813 MB，运行时另需空间。{configuration?.modelFreeBytes != null &&
          `模型所在磁盘当前可用 ${(configuration.modelFreeBytes / 1e9).toFixed(1)} GB。`}</p>
        <p>若 NVIDIA GPU 检测失败，可改选 CPU。切换运行中的设备前，先暂停照片分析，再停止 AI。</p>
      </details>
    </>
  );
}
