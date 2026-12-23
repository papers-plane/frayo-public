import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { folderName } from "./folders.ts";
import { requestThumbnail } from "./galleryImages.ts";
import type { LibraryPhoto } from "./photoPages.ts";

interface PhotoDetail {
  photo: { offline: boolean };
  filePath: string;
  format: string | null;
  bytes: number | null;
  width: number | null;
  height: number | null;
  orientation: number | null;
  captureLocal: string | null;
  captureOffset: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lensModel: string | null;
  focalMm: number | null;
  aperture: number | null;
  exposureS: number | null;
  iso: number | null;
  latitude: number | null;
  longitude: number | null;
  sha256: string | null;
}

interface InspectorProps {
  library: string;
  photo: LibraryPhoto;
  revision: string;
  cacheVersion: string | undefined;
  busy: boolean;
  generating: boolean;
  close: () => void;
  closePanel: () => void;
  step: (delta: -1 | 1) => void;
}

function fields(detail: PhotoDetail): [string, string | null][] {
  const camera = [detail.cameraMake, detail.cameraModel].filter(Boolean).join(" ");
  const swapped = detail.orientation != null && detail.orientation >= 5 && detail.orientation <= 8;
  const [width, height] = swapped ? [detail.height, detail.width] : [detail.width, detail.height];
  const exposure = detail.exposureS;
  return [
    ["格式", detail.format?.toUpperCase() ?? null],
    ["文件大小", detail.bytes == null ? null : `${detail.bytes.toLocaleString()} 字节`],
    ["图片尺寸", width && height ? `${width} × ${height}` : null],
    ["拍摄时间", detail.captureLocal && `${detail.captureLocal.replace("T", " ")}${detail.captureOffset ? " " + detail.captureOffset : ""}`],
    ["相机", camera || null],
    ["镜头", detail.lensModel],
    ["焦距", detail.focalMm ? `${detail.focalMm} mm` : null],
    ["光圈", detail.aperture ? `f/${detail.aperture}` : null],
    ["快门速度", exposure && exposure > 0 ? (exposure < 1 ? `1/${Number((1 / exposure).toPrecision(8))} 秒` : `${exposure} 秒`) : null],
    ["ISO", detail.iso ? String(detail.iso) : null],
    ["GPS", detail.latitude == null || detail.longitude == null ? null
      : `${detail.latitude.toFixed(6)}, ${detail.longitude.toFixed(6)}`],
    ["文件路径", detail.filePath],
    ["SHA-256", detail.sha256],
  ];
}

export function PhotoInspector({ library, photo, revision, cacheVersion, busy, generating, close, closePanel, step }: InspectorProps) {
  const [detail, setDetail] = useState<PhotoDetail>();
  const [detailError, setDetailError] = useState("");
  const [preview, setPreview] = useState<{ url: string; size: number }>();
  const [previewMissing, setPreviewMissing] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [generationError, setGenerationError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const filename = folderName(photo.path);

  useEffect(() => {
    let active = true;
    invoke<PhotoDetail>("photo_detail", { library, root: photo.rootId, relative: photo.path, revision })
      .then((data) => { if (active) setDetail(data); },
        () => { if (active) setDetailError("无法读取当前照片的信息"); });
    return () => { active = false; };
  }, [library, photo, revision]);

  const digest = detail?.sha256;
  useEffect(() => {
    if (!digest) return;
    const sizes = [1280, 640, 256];
    const requests: ReturnType<typeof requestThumbnail>[] = [];
    setPreview(undefined);
    setPreviewMissing(false);
    function read(index: number) {
      const size = sizes[index];
      if (!size) return;
      const request = requestThumbnail(library, photo, (url) => setPreview({ url, size }), () => {
        setPreviewMissing(true);
        read(index + 1);
      }, size, digest ?? undefined);
      request.prioritize(true);
      requests.push(request);
    }
    read(0);
    return () => requests.forEach((request) => request.cancel());
  }, [library, photo, digest, cacheVersion]);

  async function generate() {
    setRequesting(true);
    setGenerationError("");
    try {
      await invoke("start_thumbnails", { library, root: photo.rootId });
    } catch {
      setGenerationError("暂时无法启动缩略图任务，请在后台任务中查看状态。");
    } finally {
      setRequesting(false);
    }
  }

  return <aside id="photo-inspector" className="photo-inspector" aria-label="图片检查器">
    <div className="inspector-heading">
      <h2>图片详情</h2>
      <button className="secondary-button" type="button" onClick={closePanel}>收起面板</button>
      <button className="secondary-button" type="button" onClick={close}>关闭详情</button>
    </div>
    <h3 className="inspector-filename">{filename}</h3>
    <div className="inspector-preview">
      {preview ? <button type="button" className="inspector-preview-button" aria-label="放大预览"
        onClick={() => dialog.current?.showModal()}>
        <img src={preview.url} alt={filename} onError={() => { setPreview(undefined); setPreviewMissing(true); }} />
      </button> : <p role="status">{previewMissing || detailError || (detail && !digest) ? "暂无预览" : "正在读取预览…"}</p>}
    </div>
    <div className="inspector-actions">
      <button type="button" className="secondary-button" onClick={() => step(-1)}>上一张</button>
      <button type="button" className="secondary-button" onClick={() => step(1)}>下一张</button>
      {preview && <span className="preview-size">{preview.size} px 预览规格</span>}
    </div>
    {previewMissing && <div className="preview-retry">
      <p role="status">{generating ? "正在生成缩略图…" : "1280 px 预览尚未就绪"}</p>
      {!generating && <button type="button" className="secondary-button" disabled={busy || requesting || detail?.photo.offline}
        onClick={() => void generate()}>生成缩略图</button>}
      {generationError && <p className="error" role="alert">{generationError}</p>}
    </div>}
    {detailError && <p className="error" role="alert">{detailError}</p>}
    {detail?.photo.offline && <p className="notice">来源离线，显示本地索引信息。</p>}
    {detail && <dl className="inspector-fields">
      {fields(detail).filter(([, value]) => value != null && value.trim() !== "").map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>}
    <dialog ref={dialog} className="large-photo" aria-label="照片大图">
      <div className="section-heading">
        <h2>{filename}</h2>
        <button className="secondary-button" type="button" autoFocus onClick={() => dialog.current?.close()}>关闭大图</button>
      </div>
      {preview && <img src={preview.url} alt={filename} />}
    </dialog>
  </aside>;
}
