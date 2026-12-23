import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { StatusMessage } from "./ui";

type PreviewUsage = { bytes: number; budgetMib: number };
const mib = 1024 * 1024;

export function PreviewCacheSettings() {
  const [usage, setUsage] = useState<PreviewUsage>();
  const [budget, setBudget] = useState("");
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);

  function show(value: PreviewUsage) {
    setUsage(value);
    setBudget(String(value.budgetMib));
  }

  useEffect(() => {
    let alive = true;
    void invoke<PreviewUsage>("preview_cache_usage")
      .then((value) => { if (alive) show(value); })
      .catch((reason) => {
        if (!alive) return;
        setError(true);
        setMessage(String(reason));
      })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, []);

  const value = Number(budget);
  const valid = Number.isInteger(value) && value >= 32 && value <= 65536;

  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      if (!valid || busy) return;
      setBusy(true);
      setError(false);
      setMessage("");
      void invoke<PreviewUsage>("preview_cache_budget", { mib: value })
        .then((next) => {
          show(next);
          setMessage(next.bytes > next.budgetMib * mib
            ? "预算已保存。部分预览暂时无法回收，后续写入会再次尝试。"
            : "预算已保存。");
        })
        .catch((reason) => {
          setError(true);
          setMessage(String(reason));
        })
        .finally(() => setBusy(false));
    }}>
      <h3>缩略图缓存</h3>
      <p>所有图库共用此预算。优先回收较久未浏览的预览，来源在线时可重新生成。来源离线时，已回收的预览需等待重新连接。</p>
      <p>原片、工作稿、AI 索引和发布历史保留。</p>
      {usage && <p>已占用 {(usage.bytes / mib).toFixed(1)} MiB / {usage.budgetMib} MiB</p>}
      <label>
        缩略图预算（MiB）
        <input type="number" value={budget} min={32} max={65536} step={1}
          disabled={busy || !usage} onChange={(event) => setBudget(event.target.value)} />
      </label>
      <button className="primary" disabled={busy || !usage || !valid || value === usage.budgetMib}>保存预算</button>
      <StatusMessage message={busy ? "正在检查缓存…" : message} error={error} />
    </form>
  );
}
