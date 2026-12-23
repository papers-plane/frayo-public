import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { folderName } from "./folders.ts";
import { AiWorker } from "./AiWorker.tsx";
import { PhotoAnalysis } from "./PhotoAnalysis.tsx";
import { PhotoGallery, type GalleryControls } from "./PhotoGallery.tsx";
import { PhotoInspector } from "./PhotoInspector.tsx";
import type { LibraryPhoto } from "./photoPages.ts";
import { ThumbnailPreview, ThumbnailProgressView, type ThumbnailProgress } from "./ThumbnailControls.tsx";
import { Published } from "./Published.tsx";
import { SemanticSearch } from "./SemanticSearch.tsx";
import { DiscoverPhotos, type DiscoverMode } from "./DiscoverPhotos.tsx";
import { ReviewDesk, reviewSpaces, type ReviewSpace } from "./ReviewDesk.tsx";
import { Connection } from "./Connection.tsx";
import cover from "./assets/lake-cover.webp";

interface Library {
  id: string;
  name: string;
}

interface Profile {
  libraries: Library[];
  activeId: string | null;
}

interface Source {
  id: number;
  path: string;
  status: keyof typeof statusLabels;
  message: string | null;
  scanned: number;
  present: number;
  invalid: number;
  unavailable: number;
  missing: number;
  skipped: number;
}

interface Sources {
  roots: Source[];
  runningRoot: number | null;
  thumbnailRoot: number | null;
  thumbnails: Record<number, ThumbnailProgress | undefined>;
  busy: boolean;
  photoRevision: string;
}

const statusLabels = {
  ready: "待扫描",
  scanning: "扫描中断，可继续",
  paused: "已暂停",
  offline: "目录暂不可访问",
  error: "扫描异常",
  complete: "扫描完成",
};

const workspaces = {
  photos: "全部照片 Library",
  ...reviewSpaces,
  sources: "图库来源",
  server: "服务器连接",



};
type Workspace = keyof typeof workspaces | "ai";

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function App({ openStudioAlbum, backToStudio }: {
  openStudioAlbum?: (library: string) => void;
  backToStudio?: () => void;
}) {
  const native = isTauri();
  const [profile, setProfile] = useState<Profile>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<{ kind: "create" | "rename"; name: string }>();
  const [switching,setSwitching]=useState(false);
  const [workspace, setWorkspace] = useState<Workspace>("photos");
  const [historical, setHistorical] = useState(false);
  const active = profile?.libraries.find((library) => library.id === profile.activeId);

  useEffect(() => {
    if (native) void invoke<Profile>("profile").then(setProfile, (error) => setError(errorText(error)));
  }, [native]);

  async function changeProfile(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      setProfile(await invoke<Profile>("profile"));
      setForm(undefined);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const name = form.name.trim();
    if (form.kind === "rename" && active) {
      const library = active.id;
      void changeProfile(() => invoke("rename_library", { library, name }));
    } else {
      void changeProfile(async () => {
        const library = await invoke<string>("create_library", { name });
        await invoke("select_library", { library });
      });
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="工作区">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
          <span>FRAYO<span className="brand-caption">DESKTOP</span></span>
        </div>
        {backToStudio && <button className="secondary-button studio-return" onClick={backToStudio}>← 返回 Studio</button>}
        <div className="sidebar-content">
          <div className="workspace-label">高级工具</div>
          <nav className="library-nav workspace-nav" aria-label="工作区">
            {(Object.entries(workspaces) as [Workspace, string][]).filter(([view]) =>
              historical || !(view in reviewSpaces)).map(([view, label]) => (
              <button className="library-item" key={view} aria-current={workspace === view ? "page" : undefined}
                disabled={view !== "photos" && view !== "server" && !active}
                onClick={() => setWorkspace(view)}>{label}</button>
            ))}
          </nav>
          <button className="secondary-button" type="button" aria-expanded={historical}
            onClick={() => {
              if (historical && workspace in reviewSpaces) setWorkspace("photos");
              setHistorical(!historical);
            }}>{historical ? "收起历史工作区" : "打开历史工作区"}</button>
          <div className="workspace-label">本地图库</div>
          <nav className="library-nav" aria-label="本地图库">
            {profile?.libraries.map(({ id, name }) => (
              <button className="library-item" key={id} aria-current={id === active?.id ? "page" : undefined}
                disabled={busy} onClick={() => {
                  setWorkspace("photos");
                  if (id !== active?.id) {
                    setSwitching(true);
                    void changeProfile(() => invoke("select_library", { library: id })).finally(()=>setSwitching(false));
                  }
                }}>{name}</button>
            ))}
          </nav>
          <button className="secondary-button" disabled={!profile || busy}
            onClick={() => setForm({ kind: "create", name: "" })}>新建图库</button>
        </div>
        <button className="secondary-button" disabled={!native} onClick={()=>setWorkspace("ai")}>本地 AI 管理</button>
        <div className="local-status">
          <span className="status-light" aria-hidden="true" />
          <span>{native ? "本地模式" : "界面预览"}</span>
        </div>
      </aside>
      <main className="workspace">
        <header className="workspace-header">
          <h1>{active?.name ?? "本地图库"}</h1>
          {active && <button className="secondary-button" disabled={busy}
            onClick={() => setForm({ kind: "rename", name: active.name })}>重命名图库</button>}
        </header>
        {active && <LegacyReview key={active.id} library={active.id} openStudioAlbum={openStudioAlbum} />}
        {error && <p className="error" role="alert">{error}</p>}
        {form && (
          <form className="library-form" onSubmit={saveName}>
            <label htmlFor="library-name">图库名称</label>
            <input id="library-name" autoFocus required value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })} />
            <button className="secondary-button" disabled={busy || !form.name.trim()} type="submit">保存</button>
            <button className="secondary-button" disabled={busy} type="button"
              onClick={() => setForm(undefined)}>取消</button>
          </form>
        )}
        {workspace === "server" ? <Connection key={active?.id} library={active?.id}/> : switching ? <p role="status">正在切换图库…</p> : active ? <LibraryWorkspace key={active.id} library={active.id} view={workspace} /> : workspace === "photos" && (
          <section className="welcome" aria-labelledby="welcome-title">
            <img className="cover" src={cover} alt="" />
            <div className="welcome-content">
              <h2 id="welcome-title">从照片开始</h2>
              <p>{native ? "创建图库后，绑定照片所在的文件夹。" : "请在 Windows 桌面应用中管理本地图库。"}</p>
              {native && <button className="choose-button" disabled={!profile || busy}
                onClick={() => setForm({ kind: "create", name: "" })}>新建图库</button>}
            </div>
            <span className="sample-label">示例封面</span>
          </section>
        )}
        {native && <div hidden={workspace !== "ai"}><AiWorker visible={workspace === "ai"} /></div>}
      </main>
    </div>
  );
}

interface LegacySummary {
  studioRevision: number | null;
  studioPicks: number;
  legacyPicks: number;
  legacyRejections: number;
  conflicts: number;
  legacyOutsideScope: number;
  legacyDrafts: number;
  legacyPublicationEntries: number;
}

function LegacyReview({ library, openStudioAlbum }: {
  library: string;
  openStudioAlbum?: (library: string) => void;
}) {
  const [result, setResult] = useState<LegacySummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function inspect() {
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      setResult(await invoke<LegacySummary>("studio_legacy_review", { library }));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="notice" aria-label="历史工作区说明">
      <p>日常选片和发布请在 Studio 中完成。高级工具保留旧 Inbox、精选池和发布草稿，历史编辑仅在旧工作区生效。</p>
      <button className="secondary-button" type="button" disabled={busy} onClick={() => void inspect()}>
        {busy ? "正在核对…" : "核对本图库的历史整理状态"}
      </button>
      {error && <p className="error" role="alert">{error}</p>}
      {result && (
        <div role="status">
          <p>只读核对完成。历史精选或保留 {result.legacyPicks} 张，拒绝 {result.legacyRejections} 张，草稿 {result.legacyDrafts} 条，发布历史 {result.legacyPublicationEntries} 条。</p>
          {result.studioRevision === null ? <p>此图库尚无 Studio 工作稿。</p> : <>
            <p>Studio 精选 {result.studioPicks} 张，整理状态冲突 {result.conflicts} 张，当前影集范围外的历史标记 {result.legacyOutsideScope} 张。</p>
            {openStudioAlbum && <button type="button" className="secondary-button" onClick={() => openStudioAlbum(library)}>在 Studio 打开此影集</button>}
          </>}
        </div>
      )}
    </section>
  );
}

function LibraryWorkspace({ library, view }: { library: string; view: Workspace }) {
  const [snapshot, setSnapshot] = useState<Sources>();
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [pending, setPending] = useState(false);
  const [revision, setRevision] = useState(0);
  const [mode,setMode]=useState<DiscoverMode|"gallery"|"semantic">("gallery");
  const [tasks,setTasks] = useState(false);
  const [preview, setPreview] = useState<number>();
  const [selection, setSelection] = useState<{ photo: LibraryPhoto; revision: string }>();
  const [panel, setPanel] = useState(false);
  const navigation = useRef<GalleryControls>(null);
  const selected = selection?.revision === snapshot?.photoRevision ? selection?.photo : undefined;
  const inspecting = panel && selected !== undefined && view === "photos" && mode==="gallery";
  const task = selected && snapshot?.thumbnails[selected.rootId];
  const closeDetail = () => { setSelection(undefined); setPanel(false); };

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await invoke<Sources>("library_sources", { library });
        if (live) {
          setSnapshot(data);
          setLoadError("");
        }
      } catch (error) {
        if (live) setLoadError(errorText(error));
      } finally {
        if (live) timer = setTimeout(load, 750);
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [library, revision]);

  async function action(command: string, root?: number, force?: boolean) {
    setError("");
    setPending(true);
    try {
      await invoke(command, { library, root, force });
    } catch (error) {
      setError(errorText(error));
    } finally {
      setPending(false);
      setRevision((value) => value + 1);
    }
  }

  return (
    <>
    <button className="secondary-button" aria-expanded={tasks} onClick={()=>setTasks(!tasks)}>后台任务 · {snapshot?.busy ? "运行中" : "空闲"}</button>
    {tasks && <section className="sources" aria-label="任务状态"><h2>任务状态</h2>{!snapshot?.busy && <p>当前没有运行中的任务</p>}{snapshot?.roots.map(source=><div key={source.id}>{snapshot.runningRoot===source.id && <p>{folderName(source.path)} · 已检查 {source.scanned} 项</p>}{snapshot.thumbnails[source.id] && <ThumbnailProgressView progress={snapshot.thumbnails[source.id]!}/>}</div>)}{snapshot?.busy && <p>在图库来源中管理扫描和缩略图任务。</p>}</section>}
    {view === "published" && <Published library={library}/>}
    {view !== "published" && view in reviewSpaces && snapshot && <ReviewDesk key={view} library={library} space={view as ReviewSpace} tasks={snapshot} revision={snapshot.photoRevision} roots={snapshot.roots}/>}
    {view==="photos" && <nav className="review-tools" aria-label="图库浏览模式">{([["gallery","照片墙"],["timeline","时间线"],["map","地点地图"],["search","筛选与排序"],["semantic","语义检索"]] as const).map(([id,label])=>
      <button key={id} aria-pressed={mode===id} onClick={()=>setMode(id)}>{label}</button>)}</nav>}
    {view==="photos" && mode==="semantic" && <SemanticSearch key={library} library={library}/>}
    {view==="photos" && mode!=="semantic" && mode!=="gallery" && snapshot && <DiscoverPhotos key={mode+snapshot.photoRevision} catalog={{library,revision:snapshot.photoRevision}} tasks={snapshot} mode={mode}/>}
    <div className="photo-workbench" data-inspecting={inspecting} hidden={view !== "photos"||mode!=="gallery"} onKeyDown={(event) => {
      if (!inspecting || (event.target instanceof Element && event.target.closest("dialog"))) return;
      if (event.key === "Escape") closeDetail();
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        navigation.current?.step(event.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
      <div className="photo-workbench-main">
        {selected && !panel && <button className="secondary-button reopen-inspector" type="button"
          aria-controls="photo-inspector" aria-expanded={false} onClick={() => setPanel(true)}>展开检查器</button>}
        {loadError && <p className="error" role="alert">{loadError}</p>}
        {snapshot ? <PhotoGallery library={library} revision={snapshot.photoRevision} active={view === "photos"&&mode==="gallery"}
          selected={selected} inspecting={inspecting} controls={navigation}
          onSelect={(photo, revision) => { setSelection({ photo, revision }); setPanel(true); }}
          cacheVersions={Object.fromEntries(Object.entries(snapshot.thumbnails)
            .map(([root, job]) => [root, job && `${job.status}:${job.status === "running" ? "" : job.generated}`]))} />
          : !loadError && <p className="empty" role="status">正在读取图库…</p>}
        {snapshot?.roots.length === 0 && <p className="notice">前往「图库来源」绑定照片文件夹。</p>}
      </div>
      {inspecting && selection && snapshot && <PhotoInspector
        key={JSON.stringify([selection.revision, selected.rootId, selected.path])}
        library={library} photo={selected} revision={selection.revision}
        cacheVersion={task?.status === "running" ? "running" : JSON.stringify(task)}
        busy={snapshot.busy} generating={snapshot.thumbnailRoot === selected.rootId}
        close={closeDetail}
        closePanel={() => setPanel(false)} step={(delta) => navigation.current?.step(delta)} />}
    </div>

    {view === "sources" && <section className="sources" aria-labelledby="sources-title">
      <div className="section-heading">
        <h2 id="sources-title">{workspaces[view]}{snapshot && ` · ${snapshot.roots.length}`}</h2>
        {view === "sources" && <button className="choose-button" disabled={pending} onClick={() => void action("bind_folders")}>
          <span className="folder-glyph" aria-hidden="true" />绑定文件夹
        </button>}
      </div>
      <p className="notice">绑定文件夹后可扫描、重新校验内容或生成缩略图。</p>
      {loadError && <p className="error" role="alert">{loadError}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {snapshot?.busy && snapshot.runningRoot === null && snapshot.thumbnailRoot === null && <p role="status">另一个图库有后台任务。</p>}
      {snapshot?.roots.length ? (
        <ul className="folder-list">
          {snapshot.roots.map((source) => {
            const running = snapshot.runningRoot === source.id;
            const thumbnailRunning = snapshot.thumbnailRoot === source.id;
            const images = snapshot.thumbnails[source.id];
            const resumable = ["scanning", "paused", "error", "offline"].includes(source.status);
            return (
              <li className="source-row" key={source.id}>
                <span className="source-icon"><span className="folder-glyph" aria-hidden="true" /></span>
                <div className="source-info">
                  <strong>{folderName(source.path)}</strong>
                  <small title={source.path}>{source.path}</small>
                  <p className="scan-status" role="status">
                    {running ? `已检查 ${source.scanned} 个候选文件` : statusLabels[source.status]}
                    {" · "}{source.present} 张可用
                    {source.invalid > 0 && ` · ${source.invalid} 个无效`}
                    {source.unavailable > 0 && ` · ${source.unavailable} 个暂不可读`}
                    {source.missing > 0 && ` · ${source.missing} 个已缺失`}
                    {source.skipped > 0 && ` · ${source.skipped} 项重解析点已跳过`}
                  </p>
                  {source.message && !running && <p className="scan-status">{source.message}</p>}
                  {images && !running && <ThumbnailProgressView progress={images} />}
                </div>
                <div className="source-actions">
                  <button className="secondary-button" disabled={pending || (snapshot.busy && !running)}
                    onClick={() => void action(running ? "pause_scan" : "start_scan", source.id)}>
                    {running ? "暂停" : resumable ? "继续扫描" : "扫描"}
                  </button>
                  {!running && source.present > 0 && <button className="secondary-button" disabled={pending || snapshot.busy}
                    onClick={() => void action("start_scan", source.id, true)}>重新校验内容</button>}
                  {source.present > 0 && <>
                    <button className="secondary-button" disabled={pending || (snapshot.busy && !thumbnailRunning)}
                      onClick={() => void action(thumbnailRunning ? "pause_scan" : "start_thumbnails", source.id)}>
                      {thumbnailRunning ? "暂停缩略图" : images?.status === "paused" ? "继续缩略图" :
                        images?.status === "error" || images?.status === "partial" ? "重试缩略图" : "生成缩略图"}
                    </button>
                    <button className="secondary-button" onClick={() => setPreview(source.id)}>预览缩略图</button>
                  </>}
                  {view === "sources" && <button className="secondary-button" disabled={pending || running || thumbnailRunning}
                    onClick={() => void action("unbind_folder", source.id)}>解除绑定</button>
                  }
                </div>
              </li>
            );
          })}
        </ul>
      ) : <p className="empty">{snapshot ? "尚未绑定文件夹" : "正在读取文件夹…"}</p>}
      {preview !== undefined && <ThumbnailPreview key={preview} library={library} root={preview} close={() => setPreview(undefined)} />}
      <PhotoAnalysis library={library} />
    </section>}
    </>
  );
}
