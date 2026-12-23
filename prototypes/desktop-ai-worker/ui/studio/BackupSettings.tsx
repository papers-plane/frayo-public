import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { StatusMessage } from "./ui";

type Location = { path: string; isolated: boolean };
type Backup = { path: string; createdAt: number };
const lastKey = "frayo.workspace.last-backup";

export function BackupSettings({ ready }: { ready: boolean }) {
  const [location, setLocation] = useState<Location>();
  const [last, setLast] = useState<Backup>(() => {
    try { return JSON.parse(localStorage.getItem(lastKey) ?? "null") ?? undefined; }
    catch { return undefined; }
  });
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    void invoke<Location>("workspace_data_location").then(setLocation, e => setError(String(e)));
    const subscription = listen<string>("workspace-backup-progress", ({ payload }) => setStatus(payload));
    void subscription.catch(e => setError(String(e)));
    return () => { void subscription.then(unlisten => unlisten()).catch(() => {}); };
  }, []);

  async function run(message: string, operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    setStatus(message);
    try { await operation(); }
    catch (reason) { setStatus(""); setError(String(reason)); }
    finally { setBusy(false); }
  }

  function open(path: string) {
    void run("", () => invoke("workspace_open_directory", { path }));
  }

  return <>
    <p>资料目录 {location?.path || "正在读取…"}</p>
    {location?.isolated && <p>当前打开的是恢复的独立副本。</p>}
    <p>备份包含工作稿、影集、图库元数据和已有 AI 索引。请单独备份原始照片。</p>
    <p>缩略图、发布中的上传、服务器密码和 AI 模型需通过各自原有方式管理。</p>
    <p>{last ? `最近备份 ${new Date(last.createdAt * 1000).toLocaleString()}` : "尚无应用内备份记录"}</p>
    <div className="row">
      <button type="button" className="primary" disabled={!ready || busy} onClick={() => void run("等待选择位置，随后复制并校验资料…", async () => {
        const result = await invoke<Backup | null>("workspace_backup");
        if (!result) { setStatus("已取消备份。"); return; }
        setLast(result);
        localStorage.setItem(lastKey, JSON.stringify(result));
        setStatus("备份已完成并通过校验。");
      })}>选择位置并备份</button>
      {last && <button type="button" disabled={busy} onClick={() => open(last.path)}>打开备份目录</button>}
      {location && <button type="button" disabled={busy} onClick={() => open(location.path)}>打开资料目录</button>}
    </div>
    <h3>恢复工作资料</h3>
    <p>选择 FRAYO 创建的备份目录。确认前会检查文件摘要、完整性与版本。恢复结果会在下次启动时作为独立副本打开。</p>
    <div className="row">
      <button type="button" disabled={!ready || busy} onClick={() => void run("等待选择备份，随后进行预检…", async () => {
        const confirmed = await invoke<boolean>("workspace_restore");
        setStatus(confirmed ? "恢复副本已准备好。请正常退出并重新打开 FRAYO。" : "已取消恢复。");
      })}>选择并检查备份</button>
      {location?.isolated && <button type="button" disabled={busy} onClick={() => void run("", async () => {
        await invoke("workspace_select_default");
        setStatus("下次打开 FRAYO 将返回原工作资料。恢复副本仍保存在资料目录中。");
      })}>下次启动返回原资料</button>}
    </div>
    <StatusMessage message={error || status} error={!!error} />
  </>;
}
