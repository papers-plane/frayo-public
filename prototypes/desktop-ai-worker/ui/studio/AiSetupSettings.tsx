import { AiCache } from "./AiCache";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { aiMessage, indexActive, type LibraryAiStatus } from "../libraryAi";
import { modelIssue, type Health } from "./Assistant";
import { actualDevice, size } from "./aiSetup";
import type { useAiSetup } from "./useAiSetup";
import { StatusMessage } from "./ui";

type Configuration = {
  runtimeFound: boolean;
  workerFound: boolean;
  runtime?: string | null;
  modelDirectory?: string | null;
};

type Props = {
  library?: string;
  manager: ReturnType<typeof useAiSetup>;
  open: (target?: "来源" | "AI") => void;
};

export function AiSetupSettings({ library, manager, open }: Props) {
  const { mode, setMode, setup, active, pending, test, verified, failure, act, enable } = manager;
  const [configuration, setConfiguration] = useState<Configuration>();
  const [health, setHealth] = useState<Health & { fallback_reason?: string }>();
  const [stats, setStats] = useState<LibraryAiStatus>();
  const [backend, setBackend] = useState<"cpu" | "cuda">("cpu");
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState("");
  async function exportPack(gpu: boolean) {
    setExporting(true);
    setExportResult("正在校验并复制组件，请等待完成…");
    try {
      const result = await invoke<{message: string}>("ai_cache_manage", { action: gpu ? "exportGpu" : "exportCpu" });
      setExportResult(result.message || "已取消导出。");
    } catch (reason) {
      setExportResult(typeof reason === "string" ? reason : "导出失败，请检查空间和组件缓存。");
    } finally {
      setExporting(false);
    }
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [confirm, setConfirm] = useState<"remove" | "rollback">();

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    setStats(undefined);
    void invoke<Configuration>("ai_worker_configuration").then((data) => {
      if (live) setConfiguration(data);
    }, () => {
      if (live) setError("暂时无法检测组件位置，请重新打开设置。");
    });
    async function poll() {
      try {
        const current = await invoke<Health>("ai_worker_health");
        if (live) setHealth(current);
        if (library) {
          const progress = await invoke<LibraryAiStatus>("semantic_library", { library, request: { op: "status" } });
          if (live) setStats(progress);
        }
        if (live) setPollError("");
      } catch (reason) {
        if (live) setPollError(aiMessage(String(reason)));
      } finally {
        if (live) timer = setTimeout(poll, 1500);
      }
    }
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [library, setup?.installed, test]);

  async function stop() {
    setBusy(true);
    setError("");
    manager.clear();
    try {
      await invoke("ai_worker_stop");
      setHealth(await invoke<Health>("ai_worker_health"));
    } catch (reason) {
      setError(aiMessage(String(reason)));
    } finally {
      setBusy(false);
    }
  }

  const running = health?.status === "ready";
  const launching = health?.status === "starting" || health?.status === "restarting";
  const indexing = indexActive(stats) || stats?.workerBusy || (!!library && !stats);
  const info = health?.info;
  const mock = health?.backend === "mock";
  const device = actualDevice(health);
  const hasRuntime = setup?.installed || configuration?.runtimeFound;
  const hw = setup?.hardware;
  const resume = setup?.phase === "paused";
  const wantsCuda = setup && (active || resume ? setup.installingCuda : mode === "auto" ? setup.recommended === "cuda" : mode === "cuda");
  const needed = setup && (wantsCuda ? setup.gpuRequiredBytes : setup.requiredBytes);
  const total = setup && (wantsCuda ? setup.gpuTotalBytes : setup.totalBytes);
  const remaining = setup && (wantsCuda ? setup.gpuDownloadBytes : setup.cpuDownloadBytes);
  const installed = setup && (wantsCuda ? setup.gpuInstalledBytes : setup.installedBytes);
  const upgrade = wantsCuda && setup?.installed && !setup.gpuInstalled;
  const lowSpace = setup && needed != null && setup.freeBytes < needed;
  const fallback = health?.fallback_reason;
  const locked = exporting || busy || pending || !!test || active || launching || !health || !!indexing;
  const problem = failure || error || pollError || modelIssue(health) || aiMessage(health?.error || "");
  const canInstall = !locked && !running && !!configuration?.workerFound && !lowSpace && !!setup?.totalBytes;
  const installing = setup && (active || resume);
  const download = setup && setup.totalBytes > 0 && setup.downloadedBytes > 0;

  return (
    <>
      <p>用关键词搜索照片，或从一张照片找相似作品。分析在本机完成，照片不会上传。暂不启用也能导入、选片和编辑影集。</p>
      <div className="note">
        <strong role="status">{test || (active ? setup?.message || "正在准备运行组件…" :
          !setup && !failure ? "正在检查电脑…" : launching ? "正在启动本地 AI…" :
          mock ? "模拟模式 · 无真实推理" :
          device && !problem && (!verified || verified === info?.semantic_device)
            ? (verified ? "AI 已就绪 · " : "图片理解模型已加载 · ") + device :
          running ? "本地 AI 已启动，等待检测" : hasRuntime ? "已找到本地组件" : "尚未启用本地 AI")}</strong>
        {setup && !running && <>
          <p>{setup.recommended === "cuda" ? "检测到兼容的 NVIDIA 显卡，推荐 GPU 加速。启用后将实际测试。" : "推荐 CPU 标准模式 · 无需独立显卡"}</p>
          <div className="row">
            <label>运行方式
              <select value={mode} disabled={locked || resume} onChange={e => setMode(e.target.value as typeof mode)}>
                <option value="auto">自动推荐</option>
                <option value="cpu">CPU 标准模式</option>
                <option value="cuda">NVIDIA GPU 加速</option>
              </select>
            </label>
          </div>
          {setup.installed && <p>已安装 {setup.gpuInstalled ? "GPU 加速组件（含 CPU 支持）" : "CPU 组件"}</p>}
          {wantsCuda && <p>{mode === "auto" ? "显卡不可用或显存不足时，会自动改用 CPU 并说明原因。" : "手动选择 GPU 时不会自动改用 CPU。"}</p>}
          {(!setup.installed || installing || upgrade) && <>
            <p>预计下载 {size(remaining ?? 0)} · 全量 {size(total ?? 0)} · 解包约 {size(installed ?? 0)}</p>
            <p>安装需预留 {size(needed ?? 0)} · 可用 {size(setup.freeBytes)}</p>
            {lowSpace && !active && <p role="alert">可用空间不足。请先释放磁盘空间，再重新打开设置。</p>}
          </>}
        </>}
        {installing && download && <>
          <progress aria-label="组件下载" value={setup.downloadedBytes} max={total} />
          <p>已准备 {size(setup.downloadedBytes)} / {size(total ?? 0)}</p>
        </>}
        {setup && !active && ["error", "paused", "cancelled"].includes(setup.phase) &&
          <p role={setup.phase === "error" ? "alert" : "status"}>{setup.message}</p>}
        {running && fallback && <p role="status">{fallback === "out_of_memory" ? "显存不足" : "显卡或驱动当前不可用"}，已改用 CPU。可停止 AI 后重新检测显卡。</p>}
        {running && setup?.installed && <p>已安装 {setup.gpuInstalled ? "NVIDIA GPU 与 CPU 支持" : "CPU 组件"} · 当前任务设备 {device || "待实测"}</p>}
        {configuration && !configuration.workerFound && <p role="alert">应用缺少 AI 组件，请使用 FRAYO 安装程序修复。</p>}
        {info && !mock && <p>图片理解{device ? "已加载" : "待验证"} · 中文搜索增强{info.translation_available ? "已找到，使用时校验" : "未安装"}</p>}
        {stats && <p>图库已索引 {stats.processed} / {stats.total} · 待分析 {stats.pending} · 失败 {stats.failed} · {aiMessage(stats.state)}</p>}
        {stats?.task && <p>当前任务已处理 {stats.task.processed} / {stats.task.total} 张</p>}
      </div>
      <StatusMessage message={problem} error />
      <div className="row">
        {active ? setup?.phase !== "switching" && <>
          <button disabled={pending} onClick={() => act("pause")}>暂停安装</button>
          <button disabled={pending} onClick={() => act("cancel")}>取消安装</button>
        </> : <>
          {(!hasRuntime || upgrade || resume || setup?.phase === "error") && !running && <button className="primary"
            disabled={!canInstall} onClick={() => act("install")}>
            {resume ? "继续安装并启用" : setup?.phase === "error" || setup?.phase === "cancelled" ? "重试安装" : upgrade ? "增装 GPU 加速并启用" : "一键安装并启用"}
          </button>}
          {hasRuntime && !running && !resume && <button className={upgrade ? "" : "primary"} disabled={locked}
            onClick={() => enable(wantsCuda && setup?.gpuInstalled ? "cuda" : "cpu")}>
            启用并检测 {wantsCuda && setup?.gpuInstalled ? "GPU" : "CPU"}</button>}
          {running && !mock && <button disabled={locked}
            onClick={() => enable(health.backend === "cuda" ? "cuda" : "cpu", false)}>检测本地 AI</button>}
          {(running || launching) && <button disabled={busy || pending || !!test || indexing} onClick={stop}>停止 AI</button>}

          {!running && !test && <button onClick={() => open()}>暂时跳过</button>}
        </>}
      </div>
      {device && !test && !active && <div className="row">
        <button className="primary" onClick={() => open("来源")}>{library ? "打开图库分析与进度" : "创建影集并导入照片"}</button>
        {library && <button onClick={() => open("AI")}>搜索与查找相似照片</button>}
      </div>}
      {(setup?.installed || setup?.canRollback) && <details>
        <summary>管理存储与修复</summary>
        <p>模型合计占用 {size(setup.modelBytes)}。修复会重新校验组件。移除组件保留照片、工作稿和索引。</p>
        {(running || launching) && <p>请先暂停分析并停止 AI。</p>}
        <div className="row">
          <button disabled={!canInstall} onClick={() => act("install")}>修复组件</button>
          {setup.canRollback && <button disabled={locked || running} onClick={() => setConfirm("rollback")}>恢复上一版</button>}
          <button disabled={locked || running} onClick={() => setConfirm("remove")}>移除 AI 组件</button>
        </div>
        {confirm && <div className="note">
          <p>{confirm === "remove" ? "移除后再次启用需要重新安装。" : "下次启用将使用上一版组件。"}</p>
          <button disabled={locked || running} onClick={() => { void act(confirm); setConfirm(undefined); }}>
            {confirm === "remove" ? "确认移除" : "确认恢复"}
          </button>
          <button onClick={() => setConfirm(undefined)}>取消</button>
        </div>}
      </details>}
      <AiCache/>
      <details>
        <summary>导出离线组件</summary>
        <p>仅供本次授权测试自用，请勿公开分发。需要完整下载缓存。导出会新建文件夹，导入时选择该文件夹。</p>
        <div className="row">
          <button disabled={active || exporting || pending} onClick={() => void exportPack(false)}>导出 CPU 组件</button>
          <button disabled={active || exporting || pending} onClick={() => void exportPack(true)}>导出 GPU 组件</button>
        </div>
        <StatusMessage message={exportResult} />
      </details>
      <details>
        <summary>高级设置与诊断</summary>
        {setup && <p>随应用提供的安装清单 · {setup.version}</p>}
        {hw && <>
          <p>{[hw.windows, hw.arch, hw.cpu, hw.avx2 ? "支持 AVX2" : "未检测到 AVX2"].join(" · ")}</p>
          <p>内存可用 {size(hw.availableBytes)} / {size(hw.ramBytes)} · {hw.gpus.join("、") || "未检测到显卡"}</p>
        </>}
        <p>手动启动使用当前已安装的组件，不自动切换设备。如需更换组件，请先停止 AI 并选择运行方式。</p>
        {!running && !launching && <div className="row">
          <label>手动选择设备
            <select value={backend} disabled={locked} onChange={e => setBackend(e.target.value === "cuda" ? "cuda" : "cpu")}>
              <option value="cpu">CPU 标准模式</option>
              <option value="cuda">NVIDIA GPU 加速</option>
            </select>
          </label>
          <button disabled={locked || !hasRuntime || !configuration?.workerFound} onClick={() => enable(backend, true, false)}>启动并检测</button>
        </div>}
        {info && <p>{[info.device, info.gpu_name || info.cpu_name, info.python && "Python " + info.python,
          info.torch && "PyTorch " + info.torch, info.cuda_runtime && "CUDA " + info.cuda_runtime].filter(Boolean).join(" · ")}</p>}
        {configuration?.runtime && <p>运行时位置 <code>{configuration.runtime}</code></p>}
        {configuration?.modelDirectory && <p>模型目录 <code>{configuration.modelDirectory}</code></p>}
      </details>
    </>
  );
}
