import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { folderName } from "./folders.ts";
import { anchorTop, arrangePhotos, captureAnchor, visibleTiles, type GalleryMode, type ScrollAnchor, type Tile } from "./galleryLayout.ts";
import { requestThumbnail } from "./galleryImages.ts";
import { loadPhotoPage, type LibraryPhoto, type PhotoKey, type PhotoPage } from "./photoPages.ts";

export interface GalleryControls {
  step: (delta: -1 | 1) => void;
}

interface GalleryProps {
  library: string;
  revision: string;
  cacheVersions: Record<number, string | undefined>;
  active: boolean;
  selected: PhotoKey | undefined;
  inspecting: boolean;
  onSelect: (photo: LibraryPhoto, revision: string) => void;
  controls: Ref<GalleryControls>;
}

export function PhotoGallery({ revision, ...props }: GalleryProps) {
  const [mode, setMode] = useState<GalleryMode>("masonry");
  return <GalleryView key={revision} {...props} mode={mode} setMode={setMode} />;
}

function GalleryView({ library, cacheVersions, mode, setMode, active, selected, inspecting, onSelect, controls }: Omit<GalleryProps, "revision"> & {
  mode: GalleryMode;
  setMode: (mode: GalleryMode) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ width: 1, height: 0, top: 0 });
  const scrollFrame = useRef<number>(undefined);
  const [page, setPage] = useState<PhotoPage>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);
  const alive = useRef(false);
  const pendingAnchor = useRef<ScrollAnchor>(undefined);
  const laidOut = useRef<{ columns: Tile[][]; width: number }>(undefined);
  const returnPoint = useRef<{ anchor?: ScrollAnchor; top: number; width: number; mode: GalleryMode; button: HTMLButtonElement }>(undefined);
  const queuedIndex = useRef<number>(undefined);

  function rememberPosition() {
    const current = laidOut.current;
    if (current && viewport.current) {
      pendingAnchor.current ??= captureAnchor(current.columns, viewport.current.scrollTop);
    }
  }

  const measure = useCallback(() => {
    const node = viewport.current!;
    const width = node.clientWidth;
    if (!width) return;
    if (laidOut.current?.width !== width) rememberPosition();
    const height = node.clientHeight;
    const top = node.scrollTop;
    setBounds((previous) => previous.width === width && previous.height === height && previous.top === top
      ? previous : { width, height, top });
  }, []);

  useLayoutEffect(() => {
    alive.current = true;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport.current!);
    measure();
    return () => {
      alive.current = false;
      observer.disconnect();
      if (scrollFrame.current !== undefined) cancelAnimationFrame(scrollFrame.current);
    };
  }, [measure]);

  const load = useCallback(async (cursor: PhotoPage["nextCursor"]) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setError("");
    setLoading(true);
    try {
      const result = await loadPhotoPage(library, cursor);
      if (!alive.current) return;
      if (result.reset) {
        pendingAnchor.current = undefined;
        queuedIndex.current = undefined;
        viewport.current!.scrollTop = 0;
      }
      setPage((previous) => cursor && previous?.revision === result.revision && !result.reset
        ? { ...result, photos: [...previous.photos, ...result.photos] }
        : result);
    } catch (reason) {
      queuedIndex.current = undefined;
      if (alive.current) setError(String(reason));
    } finally {
      inFlight.current = false;
      if (alive.current) setLoading(false);
    }
  }, [library]);

  useEffect(() => { void load(null); }, [load]);
  const layout = useMemo(() => arrangePhotos(page?.photos ?? [], bounds.width, mode), [page, bounds.width, mode]);

  useLayoutEffect(() => {
    const node = viewport.current!;
    if (!active || node.clientWidth !== bounds.width) {
      measure();
      return;
    }
    laidOut.current = { columns: layout.columns, width: bounds.width };
    const saved = returnPoint.current;
    if (!inspecting && saved) {
      node.scrollTop = saved.width === bounds.width && saved.mode === mode
        ? saved.top : (saved.anchor && anchorTop(layout.tiles, saved.anchor)) ?? saved.top;
      pendingAnchor.current = undefined;
      returnPoint.current = undefined;
      requestAnimationFrame(() => {
        if (node.isConnected && node.clientWidth) {
          const opener = [...node.querySelectorAll<HTMLButtonElement>(".photo-open")]
            .find((button) => button.dataset.photoKey === saved.button.dataset.photoKey);
          (opener ?? node).focus({ preventScroll: true });
        }
      });
    } else if (pendingAnchor.current) {
      const top = anchorTop(layout.tiles, pendingAnchor.current);
      pendingAnchor.current = undefined;
      if (top !== undefined) viewport.current!.scrollTop = top;
    }
    measure();
  }, [layout, bounds.width, mode, measure, active, inspecting]);

  useEffect(() => {
    if (!inspecting) queuedIndex.current = undefined;
  }, [inspecting]);

  useEffect(() => {
    if (!page || !inspecting || queuedIndex.current === undefined) return;
    const photo = page.photos[queuedIndex.current];
    if (!photo) return;
    queuedIndex.current = undefined;
    onSelect(photo, page.revision);
  }, [page, inspecting, onSelect]);

  useImperativeHandle(controls, () => ({
    step(delta) {
      if (!page || !selected) return;
      const index = page.photos.findIndex((photo) => photo.rootId === selected.rootId && photo.path === selected.path);
      if (index < 0) return;
      const next = page.photos[index + delta];
      if (next) {
        const tile = layout.tiles[index + delta];
        const node = viewport.current!;
        if (tile.y >= node.scrollTop + node.clientHeight || tile.y + tile.height <= node.scrollTop) {
          node.scrollTop = tile.y;
        }
        onSelect(next, page.revision);
      }
      else if (delta === 1 && page.nextCursor) {
        queuedIndex.current = index + 1;
        void load(page.nextCursor);
      }
    },
  }), [page, selected, onSelect, load, layout.tiles]);

  const loadNearby = useCallback(() => {
    const node = viewport.current!;
    if (active && !error && page?.nextCursor &&
      node.scrollTop + node.clientHeight * 2 >= node.scrollHeight) {
      void load(page.nextCursor);
    }
  }, [active, error, load, page]);
  useEffect(loadNearby, [loadNearby, layout.height, bounds]);
  const bottom = bounds.top + bounds.height;
  const visible = visibleTiles(layout.columns, bounds.top - bounds.height / 2, bottom + bounds.height / 2);

  return <section className="photo-gallery" aria-label="照片浏览">
    <div className="section-heading">
      <h2>照片</h2>
      <div className="gallery-modes" role="group" aria-label="照片布局">
        {(["masonry", "grid"] as const).map((option) => (
          <button className="secondary-button" type="button" key={option} aria-pressed={mode === option}
            onClick={() => {
              if (option === mode) return;
              rememberPosition();
              setMode(option);
            }}>{option === "masonry" ? "瀑布流" : "网格"}</button>
        ))}
      </div>
    </div>
    <div className="gallery-viewport" ref={viewport} tabIndex={0} aria-label="照片列表"
      onScroll={() => {
        if (scrollFrame.current !== undefined) return;
        scrollFrame.current = requestAnimationFrame(() => {
          scrollFrame.current = undefined;
          measure();
        });
      }} aria-busy={loading}>
      {page?.photos.length
        ? <div className="gallery-canvas" style={{ height: layout.height }}>
          {active && visible.map((tile) => {
            const photo = page.photos[tile.index];
            return <PhotoTile key={JSON.stringify([photo.rootId, photo.path])}
              library={library} photo={photo} tile={tile} cacheVersion={cacheVersions[photo.rootId]}
              priority={tile.y < bottom && tile.y + tile.height > bounds.top}
              selected={photo.rootId === selected?.rootId && photo.path === selected.path}
              inspect={(button) => {
                const node = viewport.current!;
                const top = node.scrollTop;
                if (!inspecting) returnPoint.current = {
                  anchor: captureAnchor(layout.columns, top), top, width: bounds.width, mode, button,
                };
                onSelect(photo, page.revision);
              }} />;
          })}
        </div>
        : !error && <p className="empty">{page ? "图库中还没有已索引的照片" : "正在读取照片…"}</p>}
      {error && <div role="alert" className="gallery-error">
        {error} <button className="secondary-button" onClick={() => void load(page?.nextCursor ?? null)}>重试</button>
      </div>}
    </div>
  </section>;
}

function PhotoTile({ library, photo, tile, cacheVersion, priority, selected, inspect }: {
  library: string;
  photo: LibraryPhoto;
  tile: Tile;
  cacheVersion: string | undefined;
  priority: boolean;
  selected: boolean;
  inspect: (button: HTMLButtonElement) => void;
}) {
  const request = useRef<ReturnType<typeof requestThumbnail>>(undefined);
  const [image, setImage] = useState<{ url: string; failed: boolean }>();
  const file = folderName(photo.path);
  useEffect(() => {
    setImage(undefined);
    const thumbnail = requestThumbnail(library, photo, (url) => setImage({ url, failed: false }),
      () => setImage({ url: "", failed: true }));
    request.current = thumbnail;
    return thumbnail.cancel;
  }, [library, photo, cacheVersion]);
  useEffect(() => { request.current?.prioritize(priority); }, [priority, library, photo, cacheVersion]);

  return <figure className="gallery-tile" aria-label={file} data-selected={selected}
    style={{ left: tile.x, top: tile.y, width: tile.width, height: tile.height }}>
    <button type="button" className="photo-open" aria-label={`查看照片 ${file}`} aria-pressed={selected}
      data-photo-key={JSON.stringify([photo.rootId, photo.path])}
      onClick={(event) => inspect(event.currentTarget)}>
      {image?.url && <img src={image.url} alt="" draggable={false}
        onError={() => setImage({ url: "", failed: true })} />}
      {image?.failed && <span className="gallery-placeholder">缩略图不可用</span>}
    </button>
    <figcaption><strong>{file}</strong>
      {photo.capturedAt && <span>{photo.capturedAt.slice(0, 10)}</span>}
      {photo.cameraModel && <span>{photo.cameraModel}</span>}
    </figcaption>
  </figure>;
}
