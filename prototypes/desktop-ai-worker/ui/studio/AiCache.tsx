import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { size } from "./aiSetup";
import { StatusMessage } from "./ui";

type Report = {
  runtimeBytes: number;
  modelBytes: number;
  previousBytes: number;
  cacheBytes: number;
  partialBytes: number;
  freeBytes: number;
  message: string;
};

type Action = "inspect" | "clear" | "import";

export function AiCache() {
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState<Action>();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const reclaimable = report ? report.cacheBytes + report.partialBytes : 0;

  async function manage(action: Action) {
    if (busy) return;
    setBusy(action);
    setConfirm(false);
    setError("");
    try {
      const next = await invoke<Report>("ai_cache_manage", { action });
      setReport(next);
      if (action !== "inspect") window.dispatchEvent(new Event("frayo-ai-cache-changed"));
    } catch (reason) {
      setReport(undefined);
      setError(typeof reason === "string" ? reason : "暂时无法管理本地缓存，请稍后重试。");
    } finally {
      setBusy(undefined);
    }
  }

  return <details onToggle={event => {
    if (event.currentTarget.open) void manage("inspect");
    else setConfirm(false);
  }}>
    <summary>下载缓存与离线导入</summary>
    {report && <>
      <p>当前运行组件 {size(report.runtimeBytes)} · 模型 {size(report.modelBytes)} · 可回退版本 {size(report.previousBytes)}</p>
      <p>可清理缓存 {size(reclaimable)}（含未完成下载 {size(report.partialBytes)}） · 磁盘可用 {size(report.freeBytes)}</p>
    </>}
    <p>公司网络无法下载时，可选择与本版匹配的离线组件文件夹。校验通过后再选择对应模式安装。</p>
    <div className="row">
      <button disabled={!!busy} onClick={() => void manage("import")}>导入离线组件</button>
      <button disabled={!!busy || !reclaimable || confirm} onClick={() => setConfirm(true)}>清理下载缓存</button>
      <button disabled={!!busy} onClick={() => void manage("inspect")}>刷新占用</button>
    </div>
    {confirm && <div className="note">
      <p>确认清理 {size(reclaimable)} 下载缓存？未完成的下载将从头开始，修复时可能需要重新下载。已安装组件、照片、索引和工作稿会保留。</p>
      <button disabled={!!busy} onClick={() => void manage("clear")}>确认清理</button>
      <button onClick={() => setConfirm(false)}>取消</button>
    </div>}
    <StatusMessage message={busy === "import" ? "正在选择并校验离线组件，大文件可能需要几分钟…" :
      busy === "clear" ? "正在清理下载缓存…" : busy ? "正在统计占用…" : report?.message || ""} />
    <StatusMessage message={error} error />
  </details>;
}
