import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export interface ThumbnailProgress {
  total: number;
  generated: number;
  reused: number;
  failed: number;
  status: "running" | "paused" | "complete" | "partial" | "error";
}

const labels = {
  running: "正在生成缩略图",
  paused: "缩略图任务已暂停",
  complete: "缩略图已就绪",
  partial: "部分缩略图需要重试",
  error: "缩略图任务失败",
};

export function ThumbnailProgressView({ progress }: { progress: ThumbnailProgress }) {
  const checked = progress.generated + progress.reused + progress.failed;
  return (
    <div className="thumbnail-progress">
      <span role="status">{labels[progress.status]} · {checked} / {progress.total}
        {progress.reused > 0 && ` · 复用 ${progress.reused}`}
        {progress.failed > 0 && ` · 失败 ${progress.failed}`}
      </span>
      {progress.status === "running" && (
        progress.total > 0
          ? <progress value={checked} max={progress.total} aria-label="缩略图生成进度" />
          : <progress aria-label="检查待生成的缩略图" />
      )}
    </div>
  );
}

export function ThumbnailPreview({ library, root, close }: { library: string; root: number; close: () => void }) {
  const [size, setSize] = useState(256);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let objectUrl = "";
    setUrl("");
    setError("");
    invoke<ArrayBuffer>("thumbnail_preview", { library, root, size }).then(
      (buffer) => {
        if (cancelled) return;
        const mime = new Uint8Array(buffer)[0] === 0x89 ? "image/png" : "image/jpeg";
        objectUrl = URL.createObjectURL(new Blob([buffer], { type: mime }));
        setUrl(objectUrl);
      },
      (reason: unknown) => { if (!cancelled) setError(String(reason)); },
    );
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [library, root, size]);

  return <section className="thumbnail-preview" aria-label="来源缩略图预览">
    <div className="section-heading">
      <h2>缩略图预览</h2>
      <button className="secondary-button" onClick={close}>关闭预览</button>
    </div>
    <div className="thumbnail-sizes" aria-label="预览尺寸">
      {[256, 640, 1280].map((edge) => <button key={edge} className="secondary-button"
        aria-pressed={size === edge} onClick={() => setSize(edge)}>{edge} px</button>)}
    </div>
    {error ? <p role="alert" className="error">{error}</p>
      : url ? <img src={url} alt="该来源的首张可用缩略图" />
        : <p role="status">正在读取缩略图…</p>}
  </section>;
}
