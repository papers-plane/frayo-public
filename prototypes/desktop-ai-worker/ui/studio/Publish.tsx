import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Connection, type DraftTarget } from "../Connection.tsx";
import { catalogId, displayed, releaseLabel, type Album, type Photo } from "./model.ts";
import { Picture } from "./catalog.tsx";
import { mediaProgress, uploadSize, type ReleaseReceipt } from "../publicationMedia.ts";
import { storySlots, visibleStory, type StorySlot } from "./story.ts";

type Frozen = {
  origin: string;
  account: string;
  site: string;
  gallery: string;
  binding: string;
  audience: string;
  keys: string[];
  page?: object;
  storyChapters?: StorySlot[];
  captions: Record<string, string>;
};
type Job = {
  id: string;
  state: string;
  message: string;
  processed: number;
  totalBytes: number;
  uploadedBytes: number;
  selection: Frozen;
  releaseId?: string;
  firstItem?: string;
  itemIds?: string[];
};
export function Publish({
  a,
  map,
  target,
  onTargetChange,
  revision,
  ready,
  back,
  home,
}: {
  a: Album;
  map: Map<string, Photo>;
  target?: DraftTarget;
  onTargetChange: () => void;
  revision?: string;
  ready: boolean;
  back: () => void;
  home: () => void;
}) {
  const library = a.id;
  const chapters = a.layout === "Story" ? visibleStory(a, map) : undefined;
  const keys = chapters ? chapters.flatMap(chapter => chapter.keys) : displayed(a);
  const draftStory = chapters ? storySlots(chapters) : undefined;
  const audience = target?.audience.toLowerCase();
  const publishAudience = audience === "public" ? "Public" : audience === "friends" ? "Friends" : undefined;
  const [job, setJob] = useState<Job>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [confirm, agree] = useState("");
  const [copiedJob, setCopiedJob] = useState("");
  const [receipt, setReceipt] = useState<{ jobId: string; release: ReleaseReceipt; live: boolean }>();
  const last = job?.selection;
  const same =
    last &&
    target &&
    last.site === target.siteId &&
    last.binding === target.bindingId &&
    last.gallery === target.galleryId &&
    last.origin === target.origin &&
    last.account === target.accountId &&
    last.audience.toLowerCase() === target.audience.toLowerCase();
  const galleryOrigin = last && (localStorage.getItem("frayo.gallery."+last.origin) || last.origin);
  const galleryUrl = last ? (galleryOrigin || last.origin) + "/gallery/sites/" + last.site + "/galleries/" + last.gallery : "";
  const prior = same ? last.keys : [];
  const missing = keys.filter((k) => !map.has(k) || map.get(k)?.missing);
  const added = keys.filter((k) => !prior.includes(k)).length,
    removed = prior.filter((k) => !keys.includes(k)).length;
  const captions = Object.fromEntries(keys.map((k) => [k, a.edits[k]?.caption || ""]));
  const changed = keys.filter(
    (k, i) => prior.includes(k) && (k !== prior[i] || captions[k] !== last?.captions[k]),
  ).length;
  const page = {
    title: a.title, description: a.description, templateId: a.layout,
    coverIndex: Math.max(0, keys.indexOf(a.cover)), gap: a.gap, columns: a.columns,
    focus: keys.map(k => a.edits[k]?.focus ?? 50),
    wide: keys.map(k => !!a.edits[k]?.wide),
  };
  const pageChanged = JSON.stringify(last?.page) !== JSON.stringify(page) ||
    JSON.stringify(last?.storyChapters) !== JSON.stringify(draftStory);
  const stamp = JSON.stringify([target, keys, captions, page, draftStory]);
  const current = same && receipt?.jobId === job?.id ? receipt : undefined;
  const running = job && ["queued", "preparing", "uploading"].includes(job.state);
  const call = <T,>(server: string, action: object) => invoke<T>("server_connection", { server, action });
  async function run(fn: () => Promise<unknown>) {
    wait(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    let live = true;
    async function poll() {
      try {
        const j = await invoke<Job>("publish_status", { library });
        if (live) setJob(j ?? undefined);
      } catch (e) {
        if (live) fail(String(e));
      }
    }
    void poll();
    const t = setInterval(poll, 1200);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [library]);
  async function refresh() {
    if (!job?.releaseId || !last || !same) return;
    setReceipt(undefined);
    const { origin, site, gallery } = last;
    const r = await call<ReleaseReceipt>(origin, {
      kind: "release",
      site,
      gallery,
      release: job.releaseId,
    });
    if (r.id !== job.releaseId) throw Error("版本不匹配");
    setReceipt({ jobId: job.id, release: r, live: r.currentlyPublished === true });
    if (r.currentlyPublished === undefined && r.state === "approved" && job.firstItem) {
      const page = await call<{ versionId?: string; firstPage: { items: { id: string }[] } }>(origin, {
        kind: "liveItem",
        site,
        gallery,
      });
      setReceipt({
        jobId: job.id,
        release: r,
        live: last.page || page.versionId
          ? page.versionId === job.releaseId
          : page.firstPage.items.some((i) => i.id === job.firstItem),
      });
    }
  }
  useEffect(() => {
    if (!same || !job?.releaseId || job.state !== "pending_review") return;
    const check = () => void run(refresh);
    check();
    window.addEventListener("online", check);
    return () => window.removeEventListener("online", check);
  }, [job?.id, job?.state, same]);
  async function submit() {
    if (!target || !publishAudience || confirm !== stamp || !ready || !revision) return;
    const selection = {
      origin: target.origin,
      account: target.accountId,
      site: target.siteId,
      gallery: target.galleryId,
      binding: target.bindingId,
      audience: publishAudience,
      keys,
      captions,
      page,
      storyChapters: draftStory,
      locations: Object.fromEntries(keys.map((k) => [k, [map.get(k)!.rootId, map.get(k)!.path]])),
      all: false,
    };
    await invoke("publish_start", { library, selection, studioRevision: revision });
    agree("");
  }
  const cover = map.get(a.cover || keys[0]);
  return (
    <div className="publish sheet">
      <small>03　 /　 发布准备</small>
      <h1>{a.title}</h1>
      {cover && <Picture library={catalogId(a)} p={cover} size={640} />}
      <div className="row">
        <b>
          {keys.length} 张展示 · {a.layout}
        </b>
        <button onClick={back}>返回最终预览</button>
      </div>
      <p>
        {prior.length ? "相对上次提交" : "首次提交"}　新增 {added}　更新 {changed}　移除 {removed}
      </p>
      {draftStory && <p>上传前，请在后台为目标画廊选择 Modern Portfolio 2.0.0。上传后，在该版本的详情页导入并保存 {draftStory.length} 个故事章节，再发布。</p>}
      <p>
        提交标题、描述、封面、模板、展示参数、照片顺序、图注和 480 / 1280 / 2560 px JPEG 展示副本，移除 GPS 与
        EXIF。生成后显示实际大小。需要支持 v4 清单的服务器。
      </p>
      {missing.length > 0 && <p role="alert">{missing.length} 张不可用，请在来源中重试。</p>}
      {job && last && (
        <div className="note">
          <h2>{current?.release.withdrawn ? "版本已撤回" : releaseLabel(current?.release.state || job.state, !!current?.live)}</h2>
          {!same && (
            <p>
              此任务属于此前绑定的目标 · {last.origin} / {last.gallery}
            </p>
          )}
          {!!(added + changed + removed + Number(pageChanged)) && <p>工作稿有未发布修改</p>}
          <p>
            已处理 {job.processed} 张 · {uploadSize(job.uploadedBytes)} / {uploadSize(job.totalBytes)}　{job.message}
          </p>
          {current?.release.mediaProcessing?.required && <p role="status">{mediaProgress(current.release.mediaProcessing)}</p>}
          {running && (
            <button onClick={() => run(() => invoke("publish_pause", { library }))}>暂停上传</button>
          )}
          {same && ["failed", "paused"].includes(job.state) && (
            <button onClick={() => run(() => invoke("publish_start", { library, selection: null }))}>
              重试冻结版本
            </button>
          )}
          {same && ["failed", "paused"].includes(job.state) && (
            <button disabled={busy} onClick={() => run(() => invoke("publish_cancel", { library, job: job.id }))}>取消上传</button>
          )}
          {job.releaseId && same && job.state !== "cancelled" && (
            <div className="row">
              <button disabled={busy} onClick={() => run(refresh)}>
                刷新发布状态
              </button>
              <button onClick={() => run(() => call(last.origin, { kind: "open" }))}>打开后台确认发布</button>
              {!current?.live && !current?.release.withdrawn &&
                last.storyChapters?.length && job.itemIds?.length === last.keys.length && <>
                <button disabled={busy} onClick={() => run(async () => {
                  await navigator.clipboard.writeText(JSON.stringify({
                    version: 1, releaseId: job.releaseId, itemIds: job.itemIds, chapters: last.storyChapters,
                  }));
                  setCopiedJob(job.id);
                })}>复制此版本的章节草稿</button>
                {copiedJob === job.id && <span role="status">已复制，在后台预览导入后保存。</span>}
              </>}
              {current?.live && (
                <>
                  <button
                    onClick={() =>
                      run(() => call(galleryOrigin || last.origin, { kind: "open", site: last.site, gallery: last.gallery }))
                    }
                  >
                    打开网站
                  </button>
                  <button
                    onClick={() =>
                      run(() =>
                        navigator.clipboard.writeText(
                          galleryUrl,
                        ),
                      )
                    }
                  >
                    复制链接
                  </button>
                  <a href={galleryUrl} onClick={e => {
                    e.preventDefault();
                    run(() => call(galleryOrigin || last.origin, { kind: "open", site: last.site, gallery: last.gallery }));
                  }}>{galleryUrl}</a>
                  <button onClick={() => run(() => navigator.clipboard.writeText("我的摄影作品已发布，欢迎浏览。访问权限以网站设置为准。\n" + galleryUrl))}>
                    复制分享文案
                  </button>
                  <button onClick={back}>继续编辑</button>
                  <button onClick={home}>返回网站</button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {error && <p role="alert">无法确认 · {error}</p>}
      {target ? (
        <>
          <p>
            {target.origin} / {target.galleryId} · {target.audience}
          </p>
          {audience === "private" && <p role="status">Private 在服务器后台管理，访客不可浏览。Desktop 支持向 Public 或 Friends 目标提交。</p>}
          <label className="check">
            <input
              type="checkbox"
              checked={stamp === confirm}
              disabled={!publishAudience}
              onChange={(e) => agree(e.target.checked ? stamp : "")}
            />
            确认目标、受众与图注内容，仅提交副本供审核
          </label>
          <button
            className="primary"
            disabled={
              confirm !== stamp ||
              !ready ||
              busy ||
              running ||
              !a.title.trim() ||
              !!missing.length ||
              keys.length < 1 ||
              keys.length > 100 ||
              !publishAudience
            }
            onClick={() => run(submit)}
          >
            生成副本并提交审核 · 最多 100 张
          </button>
        </>
      ) : (
        <div className="note">仅本地 · 工作稿留在这台电脑。需要发布时连接服务器并选择 Public 或 Friends 目标。</div>
      )}
      <details>
        <summary>连接服务器 / 绑定网站</summary>
        <Connection library={library} onTargetChange={() => {
          agree("");
          onTargetChange();
        }} />
      </details>
    </div>
  );
}
