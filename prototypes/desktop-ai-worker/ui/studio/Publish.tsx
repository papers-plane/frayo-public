import { submissionScope } from "./submissionScope";
import { useState, useEffect, useRef } from "react";
import { catalog,load } from "../creative/store";
import type { Site } from "../creative/types";
import { invoke } from "@tauri-apps/api/core";
import { Connection, type DraftTarget } from "../Connection.tsx";
import { catalogId, displayed, releaseLabel, type Album, type Photo } from "./model.ts";
import { Picture } from "./catalog.tsx";
import { mediaProgress, uploadSize, type ReleaseReceipt } from "../publicationMedia.ts";
import { storySlots, visibleStory, type StorySlot } from "./story.ts";

type Frozen = {
  creative?:object;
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
  home, studio,
}: {
  a: Album;
  map: Map<string, Photo>;
  target?: DraftTarget;
  onTargetChange: () => void;
  revision?: string;
  ready: boolean;
  back: () => void;
  home: () => void; studio: () => void;
}) {
  const library = a.id;
  const [editions,offer]=useState<{label:string,site:Omit<Site,"media">&{media:{id:string,alt:string}[]}}[]>([]);
  const [choice,choose]=useState("");
  const [omit,exclude]=useState<string[]>([]);
  const frozen=choice&&choice!=="legacy"?editions[Number(choice)]?.site:undefined;
  const creative=frozen?submissionScope(frozen,omit):undefined;
  const broken=creative?.pages.some(p=>p.blocks.some(b=>b.target&&!creative.pages.some(q=>q.id===b.target)));
  async function listWebsites(){
    choose("");exclude([]);offer([]);agree("");
    const found:typeof editions=[];
    for(const {id} of await catalog()){
      for(const {site,revision} of (await load(id)).history){
        found.push({label:site.title+" · 版本 "+revision+" · "+site.pages.length+" 页",site:{...site,media:site.media.map(({id,alt})=>({id,alt}))}})
      }
    }
    if(!found.length)throw Error("请先在创作工作室为自己的新网站生成发布版。");
    offer(found)
  }
  const chapters = a.layout === "Story" ? visibleStory(a, map) : undefined;
  const allowed = chapters ? chapters.flatMap(chapter => chapter.keys) : displayed(a);
  const keys = creative ? creative.media.map(m=>m.id.slice(6)) : allowed;
  const matched=!creative||(!broken&&keys.every(k=>allowed.includes(k)))&&(keys.length===creative.media.length&&keys.every(k=>creative.media.some(m=>m.id==="photo-"+k)));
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
  const captions = Object.fromEntries(keys.map((k) => [k, creative ? "" : a.edits[k]?.caption || ""]));
  const changed = keys.filter(
    (k, i) => prior.includes(k) && (k !== prior[i] || captions[k] !== last?.captions[k]),
  ).length;
  const page = {
    title: a.title, description: a.description, templateId: a.layout,
    coverIndex: Math.max(0, keys.indexOf(a.cover)), gap: a.gap, columns: a.columns,
    focus: keys.map(k => a.edits[k]?.focus ?? 50),
    wide: keys.map(k => !!a.edits[k]?.wide),
  };
  const pageChanged = creative||last?.creative ? JSON.stringify(creative)!==JSON.stringify(last?.creative) : JSON.stringify(last?.page) !== JSON.stringify(page) ||
    JSON.stringify(last?.storyChapters) !== JSON.stringify(draftStory);
  const stamp = JSON.stringify([target, keys, captions, page, draftStory,creative]);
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
  const sequence = useRef(0);
  const [stale,markStale]=useState(false);
  async function refresh() {
    if (!job?.releaseId || !last || !same) return;
    const request=++sequence.current;
    const { origin, site, gallery } = last;
    const r = await call<ReleaseReceipt>(origin, {
      kind: "release",
      site,
      gallery,
      release: job.releaseId,
    });
    if(request!==sequence.current)return;
    if (r.id !== job.releaseId) throw Error("版本不匹配");
    markStale(false);
    setReceipt({ jobId: job.id, release: r, live: r.currentlyPublished === true });
    if (r.currentlyPublished === undefined && r.state === "approved" && job.firstItem) {
      const page = await call<{ versionId?: string; firstPage: { items: { id: string }[] } }>(origin, {
        kind: "liveItem",
        site,
        gallery,
      });
      if(request!==sequence.current)return;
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
    let stopped=false, checking=false, attempts=0;
    let timer:number|undefined;
    async function check(){
      if (stopped || checking) return;
      clearTimeout(timer);
      checking=true;
      try { await refresh(); }
      catch { if(!stopped)markStale(true); }
      finally {
        checking=false;
        if(!stopped)timer=window.setTimeout(check,++attempts<12?4000:30000);
      }
    }
    void check();
    window.addEventListener("online",check);
    return ()=>{stopped=true;sequence.current++;clearTimeout(timer);window.removeEventListener("online",check)};
  }, [job?.id,job?.state,job?.releaseId,same]);
  async function submit() {
    if (!matched || !target || !publishAudience || confirm !== stamp || !ready || !revision) return;
    const selection = {
      origin: target.origin,
      account: target.accountId,
      site: target.siteId,
      gallery: target.galleryId,
      binding: target.bindingId,
      audience: publishAudience,
      keys,
      captions,
      page:creative?undefined:page,
      creative,
      storyChapters: creative?undefined:draftStory,
      locations: Object.fromEntries(keys.map((k) => [k, [map.get(k)!.rootId, map.get(k)!.path]])),
      all: false,
    };
    await invoke("publish_start", { library, selection, studioRevision: revision });
    agree("");
  }
  const cover = map.get(creative ? creative.cover?.slice(6) || keys[0] : a.cover || keys[0]);
  return (
    <div className="publish sheet">
      <small>03　 /　 发布准备</small>
      <h1>{creative?.title??a.title}</h1>
      <p>无需账号或服务器。进入编排后可直接浏览器预览或导出 HTML。要提交服务器，请先保存历史版本，再在这里选取。</p>
      <button onClick={studio} disabled={!ready}>打开编排与导出</button>
      <details>
        <summary>部署到自己的服务器</summary>
        <ol>
          <li>准备独立的 Ubuntu 24.04 x86_64 主机、Docker 和 Compose。请管理员按随包指南核对下载摘要。</li>
          <li>管理员在解压目录运行 <code>./frayo install</code>，核对端口、磁盘和服务计划。确认后等待四项服务就绪。</li>
          <li>按指南建立安全隧道，用初始化码在管理页创建账号、站点和画廊。</li>
          <li>保持隧道开启，展开下方「连接已有 FRAYO 服务器」。默认本地转发地址为 http://127.0.0.1:19082，改过端口请使用电脑这一端的端口。</li>
        </ol>
        <p>此处提供安装指引。Paper Plane 协助搭建尚未开放。</p>
      </details>
      <details open={!target}>
        <summary>连接已有 FRAYO 服务器 / 更换目标</summary>
        <p>准备服务根地址和发布账号。检测连接并配对设备后，选择站点和画廊，绑定当前图库。提交后还需审核和发布。</p>
        <Connection library={library} onTargetChange={() => {
          agree("");
          onTargetChange();
        }} />
      </details>
      {cover && <Picture library={catalogId(a)} p={cover} size={640} />}
      <div className="row">
        <b>
          {keys.length} 张展示 · {creative ? "网站" : a.layout}
        </b>
        <button onClick={back}>返回编排</button>
      </div>
      <p>
        {prior.length ? "相对上次提交" : "首次提交"}　新增 {added}　更新 {changed}　移除 {removed}
      </p>
      {!creative && draftStory && <p>上传前，请在后台为目标画廊选择 Modern Portfolio 2.0.0。上传后，在该版本的详情页导入并保存 {draftStory.length} 个故事章节，再发布。</p>}
      <p>
        提交标题、描述、封面、模板、展示参数、照片顺序、图注和 480 / 1280 / 2560 px JPEG 展示副本，移除 GPS 与
        EXIF。生成后显示实际大小。需要支持 {creative?"v5":"v4"} 清单的服务器。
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
          {stale&&same&&<p role="status">服务器状态暂未更新，当前显示上次结果。请检查网络，再刷新发布状态。</p>}
          {!!current?.release.mediaProcessing?.failed&&<p>请让管理员打开后台版本详情，修复存储或媒体服务后重试失败项，无需重复上传。</p>}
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
              {current?.live && !stale && (
                <>
                  <button
                    onClick={() =>
                      run(() => call(galleryOrigin || last.origin, { kind: "open", site: last.site, gallery: last.gallery }))
                    }
                  >
                    {last.creative?"打开画廊 · 浏览完整网站":"打开网站"}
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
          {publishAudience&&<div>
            <button disabled={busy||running} onClick={()=>run(listWebsites)}>载入已保存的版本</button>
            {<label>提交内容<select value={choice} onChange={e=>{choose(e.target.value);exclude([]);agree("")}}>
              <option value="">选择提交版本</option><option value="legacy">仅原影集照片（不含新版编排）</option>{editions.map((v,i)=><option key={i} value={String(i)}>{v.label}</option>)}
            </select></label>}
            {frozen&&creative&&<fieldset><legend>网站提交范围 · {creative.pages.length} 页 · {keys.length} 张 · 缺失 {missing.length} 张</legend>
              {frozen.pages.map(p=><label className="check" key={p.id}>
                <input type="checkbox" checked={!omit.includes(p.id)} disabled={p.id===(frozen.home??frozen.pages[0].id)}
                  onChange={e=>{exclude(e.target.checked?omit.filter(id=>id!==p.id):[...omit,p.id]);agree("")}}/>
                {p.title}{p.nav===false?"（不在导航）":""}</label>)}
              <p>包含站点封面、标志及所选页面正文。调整只影响此次提交，首页必选。</p>
              {broken&&<p role="alert">请勾选正文关联的页面，或在工作室移除关联。</p>}
              {keys.map(k=><div key={k}>{creative.media.find(m=>m.id==="photo-"+k)?.alt} · {k.slice(0,8)} · {!allowed.includes(k)?"未列入当前影集展示":!map.has(k)||map.get(k)?.missing?"原片离线":"已匹配"}</div>)}
              {!keys.length&&<p role="alert">服务器审核至少需要一张照片。</p>}
            </fieldset>}
            {!matched&&!broken&&<p role="alert">请在当前影集精选上述作品并取消隐藏。示例图片需换成图库照片。</p>}
          </div>}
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
              (!creative && choice!=="legacy") || !matched || (!!same && (job?.state==="paused"||job?.state==="failed")) || confirm !== stamp ||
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
    </div>
  );
}
