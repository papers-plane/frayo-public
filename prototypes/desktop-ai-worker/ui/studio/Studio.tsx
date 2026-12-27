import {prepareAlbum} from "../creative/AlbumBridge";
import {catalog,store} from "../creative/store";
import {example} from "../creative/examples";
import {uid} from "../creative/types";
import {Creative} from "../creative/Creative";
import { invoke } from "@tauri-apps/api/core";
import { Access } from "../Access.tsx";
import { useState, useEffect, useRef } from "react";
import { useAlbums, Picture } from "./catalog.tsx";
import { catalogId } from "./model.ts";
import { Workspace } from "./Workspace.tsx";
import { BrandMark, StatusMessage } from "./ui";
import { BackupSettings } from './BackupSettings';
import { AboutSettings } from './AboutSettings';
import { PreviewCacheSettings } from "./PreviewCacheSettings";
import { Connection, draftTarget, serverKey } from "../Connection.tsx";
import { AiSetupSettings } from "./AiSetupSettings";
import { useAiSetup } from "./useAiSetup";
import { App } from "../App.tsx";
import "./studio.css";

const icons = {
  recent: "M3 12a9 9 0 1 0 2-6L3 8m0-5v5h5m4-1v5l3 2",
  site: "M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18",
  album: "M3 4h18v16H3zM3 17l6-6 5 5 3-3 4 4M16 8h1v1h-1z",
  settings: "M4 7h5m4 0h7M4 17h10m4 0h2M9 5h4v4H9zM14 15h4v4h-4z",
  folder: "M3 5h7l2 2h9v12H3zM3 10h18",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  layers: "M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5",
  cloud: "M7 18a5 5 0 0 1 0-10 6 6 0 0 1 11 2 4 4 0 0 1 0 8M12 21V11m-4 4 4-4 4 4",
};
export function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.65"
      aria-hidden
    >
      <path d={icons[name]} />
    </svg>
  );
}
export function Studio() {
  const [jump,setJump] = useState<{album:string;item:import("./classification").SmartAlbum}>();
  const [access, setAccess] = useState(false);
  const [, setConnectionRevision] = useState(0);
  const serverOrigin = localStorage.getItem(serverKey) || "";
  useEffect(() => {
    if (!access) void invoke("diagnostic_session", {origin:serverOrigin}).catch(()=>{});
  },[access,serverOrigin]);
  const db = useAlbums();
  const [theme, setTheme] = useState(localStorage.theme || "浅色");
  const [start, setStart] = useState(localStorage.start || "最近项目");
  const [page, setPage] = useState(""),
    [libraryForSettings, setLibraryForSettings] = useState(""),
    [fold, setFold] = useState(false);
  const ai = useAiSetup(page === "设置");
  const [initialPanel, setInitialPanel] = useState<"来源" | "AI">();
  const [name, setName] = useState(""),
    [description, setDescription] = useState(""),
    [sourceId, selectSource] = useState(""),
    [removing, setRemoving] = useState(false),
    [failure, setFailure] = useState(""),
    [busy, setBusy] = useState(false);
  const [publishing,sendTo]=useState("");
  const [editing,edit] = useState("");
  const [projects,showProjects]=useState<{id:string;title:string}[]>([]);
  const [opening,preparing]=useState(false);
  const [notice,report]=useState("");
  useEffect(()=>{
    if(editing)return;
    let live=true;
    catalog().then(items=>{if(live)showProjects(items)}).catch(()=>report("无法读取本机作品，请重新打开程序。"));
    return ()=>{live=false};
  },[editing,page]);
  async function enter(make:()=>Promise<string>){
    if(opening)return;
    preparing(true);report("");
    try{edit(await make())}catch(error){report(error instanceof Error?error.message:"未能打开作品，请稍后重试")}
    finally{preparing(false)}
  }
  const a = db.list.find((x) => x.id === page);
  const activeAlbum = db.list.find((entry) => entry.id === localStorage.last) ?? db.list[0];
  const removalDialog = useRef<HTMLDialogElement>(null);
  const sourceAlbums = db.list.filter((candidate) => candidate.roots.length);
  const defaultSource = sourceAlbums.find((candidate) => candidate.id === page)
    ?? sourceAlbums.find((candidate) => candidate.id === localStorage.last)
    ?? sourceAlbums[0];
  function go(id: string) {
    if (id === "新建影集") selectSource(defaultSource?.id ?? "");
    report("");sendTo("");
    setJump(undefined);
    setInitialPanel(undefined);
    setPage(id);
    setFailure("");
  }
  useEffect(() => {
    if (db.ready && !page)
      go(
        !db.list.length
          ? "新建影集"
          : start === "继续上次编辑"
            ? db.list.find((x) => x.id === localStorage.last)?.id || db.list[0].id
            : start,
      );
  }, [db.ready]);
  useEffect(() => {
    if (a) localStorage.last = a.id;
  }, [a?.id]);
  useEffect(() => {
    if (removing) removalDialog.current?.showModal();
  }, [removing]);
  if (editing) return <Creative initial={editing} publish={target=>{edit("");go(target.id);sendTo(target.id)}} albums={db.list} dark={theme==="深色"} exit={()=>edit("")} backLabel={a?"返回选片":"返回"+page} />;
  if (access) return <Access dark={theme === "深色"} done={() => setAccess(false)} />;
  if (page === "旧图库")
    return (
      <div className={"studio-ui legacy-studio" + (theme === "深色" ? " dark" : "")}>
        <App openStudioAlbum={go} backToStudio={() => go("设置")} />
      </div>
    );
  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setFailure("");
    try {
      const source = db.list.find((candidate) => candidate.id === sourceId);
      if (sourceId && !source) throw Error("来源影集已不可用");
      go(await db.create(name.trim(), description, source && { source }));
      setName("");
      setDescription("");
      selectSource("");
    } catch (e) {
      setFailure(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={"studio " + (theme === "深色" ? "dark " : "") + (fold ? "fold" : "")}>
      <nav className="rail">
        <button className="logo" title="折叠或展开导航" onClick={() => setFold(!fold)}>
          <BrandMark />
          <b>FRAYO</b>
        </button>
        {(["最近项目", "我的网站"] as const).map((s, i) => (
          <button key={s} title={s} aria-pressed={page === s} onClick={() => go(s)}>
            <Icon name={i ? "site" : "recent"} />
            <span>{s}</span>
          </button>
        ))}

        <div className="railtitle">影集</div>
        {page !== "新建影集" && db.list.length > 0 && (
          <button className="new" title="新建影集" onClick={() => go("新建影集")}>
            ＋ <span>新建影集</span>
          </button>
        )}
        <div className="albums">
          {db.list.map((b) => (
            <button key={b.id} title={b.title} aria-pressed={page === b.id} onClick={() => go(b.id)}>
              <Icon name="album" />
              <span>{b.title}</span>
            </button>
          ))}
          {db.list.some(b=>b.smartAlbums?.length) && <div className="railtitle">智能影集</div>}
          {db.list.flatMap(b=>(b.smartAlbums??[]).filter(item=>item.version===1 && item.library===catalogId(b))
            .map(item=>({b,item}))).sort((x,y)=>Number(!!y.item.pinned)-Number(!!x.item.pinned)).map(({b,item})=>
            <button key={b.id+"."+item.name} title={b.title+" · "+item.name}
              aria-label={b.title+" · "+item.name}
              onClick={()=>{go(b.id);setJump({album:b.id,item});}}>
              <Icon name="layers"/><span>{item.pinned?"★ ":""}{item.name}</span>
            </button>)}
        </div>
        <button
          title="切换外观"
          onClick={() => {
            localStorage.theme = theme === "浅色" ? "深色" : "浅色";
            setTheme(localStorage.theme);
          }}
        >
          ◐ <span>{theme}外观</span>
        </button>
        <button title="设置" aria-pressed={page === "设置"} onClick={() => go("设置")}>
          <Icon name="settings" />
          <span>设置</span>
        </button>
      </nav>
      <main className="desk">
        {db.error && (
          <div role="alert">
            {"保存或读取失败 · " + db.error}{" "}
            <button onClick={() => (db.ready ? db.flush() : location.reload())}>重试</button>
          </div>
        )}
        {notice&&<div role="alert">{notice} <button onClick={()=>report("")}>关闭</button></div>}
        {opening&&<div role="status">正在准备作品，请稍候…</div>}
        {a ? (
          <Workspace publishing={publishing===a.id} arrange={()=>void enter(()=>prepareAlbum(a))} jump={jump} albums={db.list} initialPanel={initialPanel} key={a.id} a={a} save={db.save} saving={db.saving} failed={!!db.error} go={go}
            deleteDraft={a.libraryId && !draftTarget(a.id) ? () => {
              setFailure("");
              setRemoving(true);
            } : undefined}
            createTopic={async (title, members, cover) => go(await db.create(title, "", { source: a, members, cover }))} />
        ) : (
          <>
            <header className="top">
              <h2>{page || "读取工作稿…"}</h2>
              <span className="grow" />
              <small>{localStorage.getItem(serverKey) || "仅本机"}</small>
            </header>
            <div className="body">
              <div className="scroll">
                <div className="home">
                  {page === "新建影集" ? (
                    <form
                      className="sheet"
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        void create();
                      }}
                    >
                      <h1>{db.list.length ? "新建影集" : "创建本地影集"}</h1>
                      <label>
                        影集名称
                        <input
                          disabled={busy}
                          autoFocus
                          required
                          maxLength={60}
                          placeholder="例如，沿海公路"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                        />
                      </label>
                      <label>
                        描述 · 选填
                        <textarea
                          disabled={busy}
                          rows={4}
                          value={description}
                          placeholder="为这组作品写几句话"
                          onChange={(e) => setDescription(e.target.value)}
                        />
                      </label>
                      {!!sourceAlbums.length && <>
                        <div className="seg row" aria-label="照片来源方式">
                          <button type="button" disabled={busy} aria-pressed={!!sourceId}
                            onClick={() => selectSource(defaultSource!.id)}>沿用已有图库</button>
                          <button type="button" disabled={busy} aria-pressed={!sourceId}
                            onClick={() => selectSource("")}>导入新目录</button>
                        </div>
                        {sourceId && <label>
                          已有图库来源
                          <select value={sourceId} disabled={busy} onChange={(e) => selectSource(e.target.value)}>
                            {sourceAlbums.map((candidate) =>
                              <option key={candidate.id} value={candidate.id}>沿用「{candidate.title}」的来源</option>)}
                          </select>
                        </label>}
                      </>}
                      <p>{sourceId
                        ? "复用已有照片、预览和索引。这个影集有自己的精选、封面、顺序和发布目标。"
                        : "创建新图库和影集后选择照片文件夹。原片留在原处。"}</p>
                      <StatusMessage message={failure || (busy ? "正在创建影集…" : "")} error={!!failure} />
                      <div className="row">
                        <button className="primary" disabled={!name.trim() || busy || (!!sourceId && (db.saving || !!db.error))}>
                          创建并开始选片 →
                        </button>
                        {!db.list.length && <button type="button" disabled={busy} onClick={() => go("设置")}>设置本地 AI</button>}
                        {db.list.length > 0 && (
                          <button type="button" disabled={busy} onClick={() => go("最近项目")}>取消</button>
                        )}
                      </div>
                    </form>
                  ) : page === "设置" ? (
                    <>
                      <section className="sheet local-ai-settings">
                        <h2>本地 AI</h2>
                        <AiSetupSettings manager={ai} library={activeAlbum ? catalogId(activeAlbum) : undefined}
                          open={target => {
                            go(activeAlbum?.id ?? "新建影集");
                            setInitialPanel(target);
                          }} />
                      </section>
                      <section className="sheet">
                        <h2>外观</h2>
                        <label>
                          Studio 外观
                          <select value={theme} onChange={(event) => {
                            localStorage.theme = event.target.value;
                            setTheme(event.target.value);
                          }}>
                            <option>浅色</option>
                            <option>深色</option>
                          </select>
                        </label>
                        <label>
                          启动时打开
                          <select value={start} onChange={(event) => {
                            localStorage.start = event.target.value;
                            setStart(event.target.value);
                          }}>
                            {["最近项目", "我的网站", "继续上次编辑"].map((entry) => (
                              <option key={entry}>{entry}</option>
                            ))}
                          </select>
                        </label>
                      </section>
                      <section className="sheet">
                        <h2>数据与缓存</h2>
                        <PreviewCacheSettings />
                        <button onClick={() => go("旧图库")}>高级 · 历史图库工具</button>
                      </section>
                      <section className="sheet">
                        <h2>服务器连接</h2>
                        <p>本地整理可以离线使用。需要发布时，连接已经准备好的 FRAYO Server。</p>
                        <label>
                          查看影集的发布绑定
                          <select value={libraryForSettings || activeAlbum?.id || ""}
                            onChange={(event) => setLibraryForSettings(event.target.value)}>
                            <option value="" disabled>尚无影集</option>
                            {db.list.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
                          </select>
                        </label>
                        <Connection key={libraryForSettings || activeAlbum?.id}
                          library={libraryForSettings || activeAlbum?.id}
                          onTargetChange={() => setConnectionRevision((revision) => revision + 1)} />
                        <button onClick={() => setAccess(true)}>注册或选择其他发布服务</button>
                      </section>
                      <section className="sheet">
                        <h2>备份与恢复</h2>
                        <BackupSettings ready={db.ready && !db.saving && !db.error} />
                      </section>
                      <section className="sheet">
                        <h2>软件版本与关于</h2>
                        <AboutSettings />
                      </section>
                    </>
                  ) : (
                    db.ready && (
                      <>
                        <div className="row heading">
                          <h1>{page === "最近项目" ? "继续上次的创作" : "网站工作区"}</h1>
                          <span className="grow" />
                        </div>
                        <section className="sheet">
                          <div className="row heading"><h2>本机作品</h2><span className="grow"/>
                            <button className="primary" disabled={opening} onClick={()=>void enter(async()=>{
                              const s=example(5);
                              const id=uid();
                              await store({...s,id,title:"新网站",home:s.pages[0].id,pages:[{...s.pages[0],title:"首页",slug:"home"}]},0);
                              return id;
                            })}>新建空白网站</button>
                          </div>
                          {!projects.length&&<p>先在影集里精选照片，点「编排」即可制作摄影专题。也可以直接新建网站写文章。</p>}
                          {projects.map(item=><div className="row" key={item.id}>
                            <small>{item.id.startsWith("album-")?"影集编排":"网站"}</small>
                            <button disabled={opening} onClick={()=>edit(item.id)}>{item.title||"未命名作品"} · 继续编辑 →</button>
                          </div>)}
                          <details><summary>查看示例和模板</summary>
                            {["极简人像","风景集","模型专题","制作日志","摄影博客","空白练习"].map((label,i)=><button key={label} onClick={()=>edit(String(i))}>{label}</button>)}
                          </details>
                        </section>
                        {page==="最近项目"&&<h2>影集选片</h2>}
                        {page==="最近项目"&&!db.list.length && (
                          <div className="sheet welcomeStudio">
                            <Icon name="album" />
                            <h2>从本地照片开始</h2>
                            <p>选择照片文件夹后即可开始选片。</p>
                            <button className="primary" onClick={() => go("新建影集")}>
                              创建本地影集 →
                            </button>
                          </div>
                        )}
                        {page==="最近项目"&&<div className="recents">
                          {db.list.map((b) => {
                            const cover = b.refs[b.cover || b.order.find((k) => !b.edits[k]?.hidden) || ""];
                            return (
                              <button className="project" key={b.id} onClick={() => go(b.id)}>
                                {cover ? (
                                  <Picture p={cover} library={catalogId(b)} size={640} />
                                ) : (
                                  <div className="placeholder">
                                    <Icon name="album" />
                                  </div>
                                )}
                                <strong>{b.title}</strong>
                                <small>
                                  {draftTarget(b.id)?.origin || "本地工作稿"}　·　精选 {b.picks.length} 张
                                </small>
                                <small>{new Date(b.updated).toLocaleString()}</small>
                                <b>继续选片 →</b>
                              </button>
                            );
                          })}
                        </div>}
                        {page === "我的网站" && (
                          <details>
                            <summary>管理服务器连接</summary>
                            <button onClick={() => go("设置")}>打开设置</button>
                          </details>
                        )}
                      </>
                    )
                  )}
                </div>
              </div>
            </div>
            <footer>
              <small>FRAYO Desktop　 /　 Studio</small>
              <span className="grow" />
            </footer>
          </>
        )}
        {a && removing && <dialog ref={removalDialog} aria-labelledby="remove-draft-title" className="sheet"
            onCancel={(event) => { event.preventDefault(); if (!busy) setRemoving(false); }}>
            <h2 id="remove-draft-title">删除本机工作稿「{a.title}」？</h2>
            <p>只删除这个独立工作稿及其选片和编排。共享图库、原片、其他影集和网站发布内容会保留。</p>
            <StatusMessage message={failure} error={!!failure} />
            <div className="row">
              <button type="button" autoFocus disabled={busy} onClick={() => setRemoving(false)}>取消</button>
              <button type="button" disabled={busy || db.saving || !!db.error} onClick={async () => {
                setBusy(true);
                setFailure("");
                try {
                  await db.deleteDraft(a.id);
                  setRemoving(false);
                  go("最近项目");
                } catch (error) {
                  setFailure(String(error));
                } finally {
                  setBusy(false);
                }
              }}>删除工作稿</button>
            </div>
        </dialog>}
      </main>
    </div>
  );
}
