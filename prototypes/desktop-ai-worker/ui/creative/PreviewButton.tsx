import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { previewCopy } from "./files";import type { Site } from "./types";

type Status = { url: string | null; siteId: string | null; revision: number; opened: boolean };
type Action = "start" | "open" | "refresh" | "stop" | "status";

export function PreviewButton({ site }: { site: Site }) {
  const [state, setState] = useState<Status>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState(false);
  const [message, setMessage] = useState("");
  const serial = useRef(0);
  const busy = useRef(false);
  const same = !!state?.url && state.siteId === site.id;

  async function run(action: Action) {
    if (busy.current) return;
    const token = ++serial.current;
    if (action !== "status") {
      busy.current = true;
      setPending(true);
      setError("");
      setMessage("");
    }
    try {
      const result = await invoke<Status>("preview_manage", {
        action,
        site: action === "start" || action === "refresh" ? await previewCopy(site) : null,
      });
      if (serial.current !== token) return;
      setState(result);
      if ((action === "start" || action === "open") && !result.opened) {
        setDetail(true);
        setError("浏览器没有自动打开，请复制下方完整地址在本机打开。");
      } else if (action === "refresh") {
        setMessage("预览已更新，浏览器会自动刷新。");
      } else if (action === "stop") {
        setDetail(false);
        setMessage("本机预览已停止。");
      }
    } catch (e) {
      if (serial.current !== token) return;
      setError(typeof e === "string" && e.length < 100 ? e : "无法更新本机预览，请重试。");
      setDetail(true);
    } finally {
      if (action !== "status") {
        busy.current = false;
        setPending(false);
      }
    }
  }

  useEffect(() => {
    setDetail(false);
    setMessage("");
    setError("");
    void run("status");
    const timer = window.setInterval(() => void run("status"), 15000);
    return () => window.clearInterval(timer);
  }, [site.id]);

  return <>
    {!same && <button disabled={pending} onClick={() => void run("start")}
      title={state?.url ? "将停止上个网站的本机预览" : "在默认浏览器预览工作稿，含未发布的文章"}>
      {pending ? "正在准备预览…" : "预览网站"}
    </button>}
    {state?.url && <>
      {same && <button disabled={pending} onClick={() => void run("refresh")}>刷新预览</button>}
      <button aria-expanded={detail} onClick={() => setDetail(!detail)}>
        {same ? "仅本机可见" : "上个网站预览中"}
      </button>
      <button disabled={pending} onClick={() => void run("stop")}>停止预览</button>
    </>}
    {(error || message) && <small role={error ? "alert" : "status"}>{error || message}</small>}
    {detail && state?.url && <div className="cs4-pop" style={{ flexBasis: "100%" }}>
      <label>仅本机可见 · 工作稿预览（含未发布文章）
        <input aria-label="本机预览地址" type="text" readOnly value={state.url}
          onFocus={event => event.currentTarget.select()} style={{ width: "min(100%, 490px)" }} />
      </label>
      <button disabled={pending} onClick={() => void run("open")}>打开浏览器</button>
      <button onClick={() => setDetail(false)}>收起</button>
      <p>地址仅供本人使用，请勿分享。修改后点“刷新预览”，不会替换已生成的版本。</p>
    </div>}
  </>;
}

