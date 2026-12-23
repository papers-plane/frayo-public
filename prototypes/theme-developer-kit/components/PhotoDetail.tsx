import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import type { Capture, PhotoView } from "./api";
import { galleryUrl, photoUrl } from "./routes";

function CaptureInfo({ capture }: { capture?: Capture | null }) {
  if (!capture) return null;
  const fields = [
    ["相机", capture.camera],
    ["镜头", capture.lens],
    ["焦距", capture.focalLengthMm && capture.focalLengthMm + " mm"],
    ["光圈", capture.aperture && "ƒ/" + capture.aperture],
    ["快门", capture.shutterSeconds && capture.shutterSeconds + " s"],
    ["感光度", capture.iso && "ISO " + capture.iso],
    ["拍摄日期", capture.captureDate],
  ].filter(([, value]) => value);
  if (!fields.length) return null;
  return <details className="capture">
    <summary>拍摄信息</summary>
    <dl>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
  </details>;
}

export function PhotoDetail({ site, gallery, label, photo }: {
  site: string;
  gallery: string;
  label: string;
  photo: PhotoView;
}) {
  const [large, setLarge] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loadedSource, setLoadedSource] = useState("");
  const start = useRef<{ x: number; y: number }>(undefined);
  const returnTo = galleryUrl(site, gallery) + "#photo-" + photo.id;
  const previous = photo.previous ? photoUrl(site, gallery, photo.previous) : undefined;
  const next = photo.next ? photoUrl(site, gallery, photo.next) : undefined;
  const source = large && photo.renditions.full ? photo.renditions.full : photo.renditions.display;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
          || (event.target instanceof HTMLElement && event.target.matches("input,textarea,[contenteditable]"))) return;
      if (event.key === "Escape" && large) {
        event.preventDefault();
        setLarge(false);
        return;
      }
      const keys: Record<string, string | undefined> = { ArrowLeft: previous, ArrowRight: next, Escape: returnTo };
      const destination = keys[event.key];
      if (!destination) return;
      event.preventDefault();
      location.assign(destination);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [large, next, previous, returnTo]);

  function touchStart(event: PointerEvent) {
    if (event.pointerType === "touch" && !event.isPrimary) {
      start.current = undefined;
      return;
    }
    if (event.pointerType !== "touch" || large || (window.visualViewport?.scale ?? 1) > 1) return;
    start.current = { x: event.clientX, y: event.clientY };
  }

  function touchEnd(event: PointerEvent) {
    const point = start.current;
    start.current = undefined;
    if (!point || (window.visualViewport?.scale ?? 1) > 1) return;
    const dx = event.clientX - point.x;
    const dy = event.clientY - point.y;
    if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const destination = dx < 0 ? next : previous;
    if (destination) location.assign(destination);
  }

  return <section className={"photo-preview" + (large ? " enlarged" : "")}>
    <div className="view-toolbar">
      <a href={returnTo}>← {label}</a>
      <div className="photo-nav" aria-label="作品切换">
        {previous ? <a aria-label="上一张" href={previous}>←</a> : <span aria-hidden="true">←</span>}
        {next ? <a aria-label="下一张" href={next}>→</a> : <span aria-hidden="true">→</span>}
      </div>
    </div>
    <figure className="view-image" onPointerDown={touchStart} onPointerUp={touchEnd} onPointerCancel={() => { start.current = undefined; }}>
      {failed ? <figcaption role="status">
        <p>无法加载照片。</p>
        <button onClick={() => { setFailed(false); setRetry(value => value + 1); }}>重新加载</button>
      </figcaption> : <>
        {!large && loadedSource !== source.url && photo.renditions.thumbnail &&
          <img className="detail-placeholder" src={photo.renditions.thumbnail.url} alt="" draggable={false}
            fetchPriority="low" onError={event => { event.currentTarget.hidden = true; }} />}
        <img key={source.url + retry} src={source.url} width={source.width} height={source.height}
          alt={photo.caption} draggable={false} fetchPriority="high"
          className={loadedSource === source.url || large ? undefined : "detail-pending"}
          onLoad={() => setLoadedSource(source.url)} onError={() => setFailed(true)} />
      </>}
    </figure>
    <div className="view-caption">
      <div>
        <h1>{photo.caption || "摄影作品"}</h1>
        {photo.tags.length > 0 && <ul aria-label="标签">{photo.tags.map(tag => <li key={tag}>{tag}</li>)}</ul>}
        <CaptureInfo capture={photo.capture} />
      </div>
      {photo.renditions.full && <button aria-pressed={large} onClick={() => { setLarge(!large); setFailed(false); }}>
        {large ? "适合屏幕" : "查看高清"}
      </button>}
    </div>
  </section>;
}
