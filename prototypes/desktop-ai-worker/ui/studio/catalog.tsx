import { invoke } from "@tauri-apps/api/core";
import { useState, useEffect, useRef } from "react";
import { requestThumbnail } from "../galleryImages.ts";
import { loadPhotoPage, type PhotoCursor } from "../photoPages.ts";
import { album, catalogId, sharedAlbum, type Album, type Photo } from "./model.ts";

export type AlbumSeed = { source: Album; members?: Photo[]; cover?: string };

export function useAlbums() {
  const [list, setList] = useState<Album[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const revisions = useRef(new Map<string, number>());
  const queue = useRef(new Map<string, Album>());
  const writing = useRef(false);
  useEffect(() => {
    let live = true;
    invoke<Album[]>("studio_albums").then(
      (data) => {
        if (!live) return;
        for (const a of data) revisions.current.set(a.id, a.revision);
        setList(data.sort((a, b) => b.updated - a.updated));
        setReady(true);
      },
      (e) => setError(String(e)),
    );
    return () => {
      live = false;
    };
  }, []);
  async function flush() {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setError("");
    try {
      while (queue.current.size) {
        const a = queue.current.values().next().value!;
        const v = revisions.current.get(a.id) ?? 0;
        await invoke("studio_albums", { update: [a.id, v, a] });
        revisions.current.set(a.id, v + 1);
        if (queue.current.get(a.id) === a) queue.current.delete(a.id);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }
  function save(a: Album) {
    a = { ...a, updated: Date.now() };
    setList((l) => [a, ...l.filter((b) => b.id !== a.id)]);
    queue.current.set(a.id, a);
    void flush();
  }
  async function create(name: string, description: string, seed?: AlbumSeed) {
    const id = seed ? crypto.randomUUID() : await invoke<string>("create_library", { name });
    const a = seed ? sharedAlbum(id, name, description, seed.source, seed.members, seed.cover) : album(id, name, description);
    await invoke("studio_albums", { update: [id, 0, a] });
    revisions.current.set(id, 1);
    setList((list) => [a, ...list]);
    return id;
  }
  async function deleteDraft(id: string) {
    const revision = revisions.current.get(id);
    if (!revision || writing.current || queue.current.size) throw Error("工作稿仍有改动等待保存。");
    await invoke("studio_albums", { deleteDraft: [id, revision] });
    revisions.current.delete(id);
    localStorage.removeItem("view." + id);
    setList((previous) => previous.filter((draft) => draft.id !== id));
  }
  return { list, ready, error, saving, save, flush, create, deleteDraft };
}
type Source = {
  id: number;
  path: string;
  status: string;
  message: string;
  scanned: number;
  present: number;
  invalid: number;
  unavailable: number;
  missing: number;
  historical: number;
  available: number;
  skipped: number;
};
type Snapshot = {
  roots: Source[];
  busy: boolean;
  runningRoot: number | null;
  thumbnailRoot: number | null;
  photoRevision: string;
  thumbnails: Record<number, {
    total: number;
    generated: number;
    reused: number;
    failed: number;
    status: string;
  } | undefined>;
};
export function useCatalog(a: Album) {
  const library = catalogId(a);
  const [info, setInfo] = useState<Snapshot>();
  const [raw, setRaw] = useState<Photo[]>([]);
  const [fresh, setFresh] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [scheduled, setScheduled] = useState(false);
  const pauseKey = "paused." + library;
  const pausedRoot = useRef(Number(localStorage.getItem(pauseKey)));
  const [paused, setPaused] = useState(!!pausedRoot.current);
  const resumeRoot = useRef(0);
  const pending = useRef<number[]>([]);
  const current = useRef(a);
  current.current = a;
  function scan(roots = a.roots) {
    pausedRoot.current = 0;
    setPaused(false);
    localStorage.removeItem(pauseKey);
    pending.current = [...new Set([...pending.current, ...roots])];
    setScheduled(pending.current.length > 0);
  }
  useEffect(() => {
    let pendingRows: Photo[] = [],
      committed: Photo[] = [];
    let live = true,
      timer: number,
      revision = "",
      known = new Set<string>();
    async function tick() {
      try {
        const state = await invoke<Snapshot>("library_sources", { library, scope: current.current.roots });
        if (!live) return;
        setInfo(state);
        const active = current.current;
        if (
          state.runningRoot &&
          active.roots.includes(state.runningRoot) &&
          !committed.some((p) => p.rootId === state.runningRoot)
        ) {
          const incoming = await invoke<Photo[]>("studio_incoming", { library, root: state.runningRoot });
          if (!live) return;
          if (incoming.length > pendingRows.length) {
            pendingRows = incoming;
            setRaw(committed.concat(incoming));
          }
        }
        // Read the committed page before scheduling the next folder, including
        // the hot-cache path on reopen.
        if (!pausedRoot.current && !state.busy && state.photoRevision === revision) {
          const resume = resumeRoot.current;
          if (resume && active.roots.includes(resume)) {
            await invoke("start_thumbnails", { library, root: resume });
            resumeRoot.current = 0;
            return;
          }
          const root = pending.current.shift();
          if (root && active.roots.includes(root)) {
            await invoke("start_scan", { library, root, recursive: !active.shallow.includes(root) });
            return;
          }
          setScheduled(pending.current.length > 0);
        }
        if (state.photoRevision !== revision && !state.runningRoot) {
          let cursor: PhotoCursor | null = null,
            all: Photo[] = [];
          do {
            const page = await loadPhotoPage(library, cursor);
            if (!live || page.reset) return;
            all = all.concat(page.photos as Photo[]);
            if (!revision) setRaw(all);
            cursor = page.nextCursor;
          } while (cursor);
          const next = new Set(all.map((p) => p.sha));
          const added = [...next].filter((k) => !known.has(k));
          if (revision && added.length) setFresh(added);
          known = next;
          revision = state.photoRevision;
          committed = all;
          pendingRows = [];
          setRaw(all);
          setLoaded(true);
        }
      } catch (e) {
        if (live) setError(String(e));
      } finally {
        if (live) timer = window.setTimeout(tick, 600);
      }
    }
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [library]);
  async function bind(recursive: boolean) {
    return invoke<number[]>("bind_folders", { library, recursive });
  }
  function pause() {
    const root = info?.runningRoot ?? info?.thumbnailRoot;
    if (!root) return;
    pausedRoot.current = info?.thumbnailRoot ? root : -root;
    localStorage.setItem(pauseKey, String(pausedRoot.current));
    setPaused(true);
    pending.current = [];
    setScheduled(false);
    void invoke("pause_scan", { library, root: info?.runningRoot ?? info?.thumbnailRoot }).catch((e) =>
      setError(String(e)),
    );
  }
  function resume() {
    const root = pausedRoot.current;
    if (root > 0) resumeRoot.current = root;
    scan(a.roots.filter((id) => id !== root));
  }
  async function retryPreviews(root: number) {
    setError("");
    try {
      await invoke("start_thumbnails", { library, root });
    } catch (e) {
      setError(String(e));
    }
  }
  return { info, raw, fresh, loaded, scheduled, error, setError, bind, scan, pause, paused, resume, retryPreviews };
}
export function Picture({
  library,
  p,
  size = 256,
  generating = false,
  focus = 50,
}: {
  library: string;
  p: Photo;
  size?: number;
  generating?: boolean;
  focus?: number;
}) {
  const node = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState("");
  const [failure, setFailure] = useState("");
  const [attempt, retryNow] = useState(0);
  const previousGeneration = useRef(generating);
  useEffect(() => {
    const changed = previousGeneration.current !== generating;
    previousGeneration.current = generating;
    // A visible cache miss can occur before a generation job starts. Retry
    // at its boundaries, while keeping loaded previews and the shared queue.
    if (changed && !url) retryNow((i) => i + 1);
  }, [generating, url]);
  useEffect(() => {
    setUrl("");
    setFailure("");
    if (p.missing) return;
    let request: ReturnType<typeof requestThumbnail> | undefined;
    let visible = false, near = false;
    let deadline: number | undefined;
    function sync() {
      if (near || visible) {
        if (!request) {
          deadline = window.setTimeout(() => setFailure("预览超时，请在图库来源重试"), 30000);
          request = requestThumbnail(library, p, (loaded) => {
            clearTimeout(deadline);
            setFailure("");
            setUrl(loaded);
          }, (reason) => {
            clearTimeout(deadline);
            setFailure(previewFailureLabel(reason));
          }, size, p.sha);
        }
        request.prioritize(visible);
      } else if (request) {
        clearTimeout(deadline);
        request.cancel();
        request = undefined;
        setUrl("");
      }
    }
    const viewport = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      sync();
    });
    const preload = new IntersectionObserver(([e]) => {
      near = e.isIntersecting;
      sync();
    }, { root: node.current!.closest(".scroll"), rootMargin: "300px 0px" });
    viewport.observe(node.current!);
    preload.observe(node.current!);
    return () => {
      clearTimeout(deadline);
      viewport.disconnect();
      preload.disconnect();
      request?.cancel();
    };
  }, [library, p.sha, p.rootId, p.path, p.missing, size, attempt]);
  return (
    <span className="picture" ref={node}>
      {url ? (
        <img
          draggable={false}
          style={{ objectPosition: "50% " + focus + "%" }}
          src={url}
          onError={() => {
            setUrl("");
            setFailure("预览读取失败，请在图库来源重试");
          }}
          alt={p.path.split(/[\\/]/).pop()}
        />
      ) : (
        <small>{p.missing ? "文件不可用" : failure || "正在加载预览"}</small>
      )}
    </span>
  );
}

function previewFailureLabel(reason: string): string {
  const known = [
    "原图超过缩略图解码预算",
    "原图内容损坏或无法解码",
    "不支持生成缩略图的格式",
    "原图已变化，请重新扫描",
    "来源目录不可访问或身份已变化",
  ];
  return known.find((message) => reason.includes(message)) ?? "预览不可用，请在图库来源重试";
}
