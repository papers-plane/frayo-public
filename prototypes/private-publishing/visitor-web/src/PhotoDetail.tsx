import { useEffect, useMemo, useRef, useState } from "react";
import Lightbox from "yet-another-react-lightbox";
import type { ControllerRef, Slide } from "yet-another-react-lightbox";
import Fullscreen from "yet-another-react-lightbox/plugins/fullscreen";
import Inline from "yet-another-react-lightbox/plugins/inline";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import "yet-another-react-lightbox/styles.css";
import "./photo-viewer.css";
import type { Capture, PhotoView, Rendition } from "./api";
import { galleryUrl, photoUrl } from "./routes";
import { ThumbHashCanvas } from "./ThumbHashCanvas";

const plugins = [Inline, Fullscreen, Zoom];

declare module "yet-another-react-lightbox" {
  interface SlideTypes {
    neighbor: { type: "neighbor" };
  }
}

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

function ViewerImage({ photo, source, width, height, useDisplay }: {
  photo: PhotoView;
  source: Rendition;
  width: number;
  height: number;
  useDisplay?: () => void;
}) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [retry, setRetry] = useState(0);
  const scale = Math.min(width / source.width, height / source.height);
  return <div className="detail-media" style={{ width: source.width * scale, height: source.height * scale }}>
    {state === "failed" ? <div className="detail-error" role="status">
      <p>无法加载照片。</p>
      <button onClick={() => { setState("loading"); setRetry(value => value + 1); }}>重新加载</button>
      {useDisplay && <button onClick={useDisplay}>查看标准图片</button>}
    </div> : <>
      {photo.thumbHash
        ? <ThumbHashCanvas thumbHash={photo.thumbHash} className="detail-hash" />
        : state === "loading" && photo.renditions.thumbnail && !useDisplay &&
          <img className="detail-placeholder" src={photo.renditions.thumbnail.url} alt="" draggable={false}
            fetchPriority="low" onError={event => { event.currentTarget.hidden = true; }} />}
      <img key={retry} className={"detail-source " + (state === "loading" ? "detail-pending" : "")}
        src={source.url} width={source.width} height={source.height}
        alt={photo.caption} draggable={false} fetchPriority="high"
        onLoad={() => setState("ready")} onError={() => setState("failed")} />
    </>}
  </div>;
}

export function PhotoDetail({ site, gallery, label, photo }: {
  site: string;
  gallery: string;
  label: string;
  photo: PhotoView;
}) {
  const [large, setLarge] = useState(false);
  const controller = useRef<ControllerRef>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const returnTo = galleryUrl(site, gallery) + "#photo-" + photo.id;
  const previous = photo.previous ? photoUrl(site, gallery, photo.previous) : undefined;
  const next = photo.next ? photoUrl(site, gallery, photo.next) : undefined;
  const source = large && photo.renditions.full ? photo.renditions.full : photo.renditions.display;
  const index = previous ? 1 : 0;
  const slides = useMemo<Slide[]>(() => [
    // Adjacent photos load on their own authorized detail pages.
    ...(previous ? [{ type: "neighbor" as const }] : []),
    { src: source.url, width: source.width, height: source.height, alt: photo.caption },
    ...(next ? [{ type: "neighbor" as const }] : []),
  ], [previous, next, source, photo.caption]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
          || (event.target instanceof HTMLElement && event.target.closest("input,textarea,[contenteditable]"))) return;
      if (event.key === "Escape" && !document.fullscreenElement) {
        event.preventDefault();
        if (large) setLarge(false);
        else location.assign(returnTo);
      } else if (!viewer.current?.contains(event.target as Node)) {
        // Forward page-level navigation to YARL when focus is outside the viewer.
        if (event.key === "ArrowLeft" && previous) {
          event.preventDefault();
          controller.current?.prev();
        }
        if (event.key === "ArrowRight" && next) {
          event.preventDefault();
          controller.current?.next();
        }
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [large, next, previous, returnTo]);

  return <section className={"photo-preview" + (large ? " enlarged" : "")}>
    <div className="view-toolbar">
      <a href={returnTo}>← {label}</a>
      <div className="photo-nav" aria-label="作品切换">
        {previous ? <a aria-label="上一张" href={previous}>←</a> : <span aria-hidden="true">←</span>}
        {next ? <a aria-label="下一张" href={next}>→</a> : <span aria-hidden="true">→</span>}
      </div>
    </div>
    <div ref={viewer} className="view-image detail-viewer" aria-label="照片查看器">
      <Lightbox plugins={plugins} index={index} slides={slides}
        controller={{ ref: controller, closeOnEscape: false }}
        carousel={{ finite: true, preload: 0, padding: 0 }}
        animation={{ navigation: 0 }}
        labels={{ "Zoom in": "放大", "Zoom out": "缩小", "Enter Fullscreen": "全屏", "Exit Fullscreen": "退出全屏" }}
        on={{ view: ({ index: current }) => {
          const destination = current < index ? previous : current > index ? next : undefined;
          if (destination) location.assign(destination);
        } }}
        render={{
          buttonPrev: () => null,
          buttonNext: () => null,
          slide: ({ slide, rect }) => slide.type === "neighbor" ? <div /> :
            <ViewerImage key={source.url} photo={photo} source={source} width={rect.width} height={rect.height}
              useDisplay={large ? () => setLarge(false) : undefined} />,
        }} />
    </div>
    <div className="view-caption">
      <div>
        <h1>{photo.caption || "摄影作品"}</h1>
        {photo.tags.length > 0 && <ul aria-label="标签">{photo.tags.map(tag => <li key={tag}>{tag}</li>)}</ul>}
        <CaptureInfo capture={photo.capture} />
      </div>
      {photo.renditions.full && <button aria-pressed={large} onClick={() => setLarge(value => !value)}>
        {large ? "适合屏幕" : "查看高清"}
      </button>}
    </div>
  </section>;
}
