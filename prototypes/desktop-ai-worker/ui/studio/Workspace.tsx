import { PhotoGrid } from "./PhotoGrid.tsx";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Studio.tsx";
import {
  shortName,
  catalogId,
  scope,
  displayed,
  affected,
  remove,
  editPhotos,
  type Album,
  type Photo,
  type Edit,
  type Layout,
} from "./model.ts";
import { useCatalog, Picture } from "./catalog.tsx";
import { Gallery, Design, type DesignSection } from "./Gallery.tsx";
import { Assistant, LibraryAnalysis } from "./Assistant.tsx";
import { Publish } from "./Publish.tsx";
import { Curation } from "./Curation.tsx";
import { MetadataConfirmation } from "./MetadataConfirmation.tsx";
import { copyInventory, effectiveMetadata } from "./curation.ts";
import { draftTarget } from "../Connection.tsx";
import { SmartPanel, useClassification } from "./SmartPanel";
import { emptyRules, evaluate, rowFor, toggle, type SmartAlbum, type Decisions, type Rules } from "./classification";
import { indexActive } from "../libraryAi";

const modes = ["选片", "编排", "发布"],
  filters = ["全部", "待处理", "精选", "排除"] as const;
const file = (p: Photo) => p.path.split(/[\\/]/).pop() ?? p.path;
type Props = {
  publishing:boolean;
  arrange: () => void;
  albums: Album[];
  jump?: {album:string; item:SmartAlbum};
  initialPanel?: "来源" | "AI";
  a: Album;
  save: (a: Album) => void;
  go: (s: string) => void;
  saving: boolean;
  failed: boolean;
  deleteDraft?: () => void;
  createTopic: (title: string, members: Photo[], cover: string) => Promise<void>;
};
export function Workspace({ publishing, arrange, albums, jump, initialPanel, a, save: write, go, saving, failed, createTopic, deleteDraft }: Props) {
  const key = "view." + a.id;
  const [publishTarget, setPublishTarget] = useState(() => draftTarget(a.id));
  const [view, set] = useState(
    () =>
      ({

        rules: emptyRules,
        filter: "全部",
        query: "",
        stars: "",
        sort: "精选顺序",
        size: 218,
        ...JSON.parse(localStorage.getItem(key) || "{}"),
        ...(publishing?{mode:2}:{mode:0}),
      }) as { mode: number; filter: string; query: string; stars: string; sort: string; size: number; rules: Rules },
  );
  const { mode: storedMode, filter, query, stars, sort, size, rules } = view;
  const mode = storedMode === 1 ? 0 : storedMode;
  const change = (patch: Partial<typeof view>) => {
    const next = { ...view, ...patch };
    set(next);
    localStorage.setItem(key, JSON.stringify(next));
  };
  const [section, setSection] = useState<DesignSection>("页面设计");
  const inspector = useRef<HTMLElement>(null);
  function inspectSection(next: DesignSection) {
    setSection(next);
    show("模板");
    if (inspector.current) inspector.current.scrollTop = 0;
  }
  const defaultPanel = () => window.matchMedia("(min-width: 1200px)").matches && localStorage.smartPanel !== "hide" ? "智能筛选" : "";
  const [panel, show] = useState(initialPanel ?? (mode === 1 ? "模板" : mode===0 && a.roots.length ? defaultPanel() : "")),
    [editing, setEditing] = useState("");
  function togglePanel() {
    const open=panel!=="智能筛选";
    if (window.matchMedia("(min-width: 1200px)").matches) localStorage.smartPanel=open?"show":"hide";
    show(open?"智能筛选":"");
  }
  const
    [target, point] = useState(""),
    [selection, choose] = useState<string[]>([]),
    [inspect, look] = useState<string[]>([]);
  const [zoom, magnify] = useState(false),
    [narrow, phone] = useState(false),
    [trial, tryLayout] = useState<Layout>(),
    [removeId, ask] = useState(0),
    [deep, recurse] = useState(true);
  const [notice, tell] = useState(""),
    [batch, setBatch] = useState<string[]>([]);
  const [analysisExpanded, setAnalysisExpanded] = useState(initialPanel === "来源");
  const [organizing, organize] = useState(false);
  const anchor = useRef("");
  type Snapshot = { album: Album; decisions?: Decisions };
  const past = useRef<Snapshot[]>([]), future = useRef<Snapshot[]>([]);
  const owner = albums.find(b => b.id === catalogId(a));
  const decisions = owner?.classificationReview;
  const [skip, skipAnalysis] = useState(false);
  const cat = useCatalog(a),
    { info, raw } = cat;
  const offline = info?.roots.filter((r) => r.status === "offline").map((r) => r.id).join(",") ?? "";
  const availablePaths = useMemo(() => {
    const offlineRoots = new Set(offline ? offline.split(",").map(Number) : []);
    return raw.map((p) => offlineRoots.has(p.rootId) ? { ...p, missing: true } : p);
  }, [raw, offline]);
  const photos = useMemo(() => scope(a, availablePaths), [a, availablePaths]);
  const all = useMemo(() => [...photos.values()], [photos]);
  const ai = useClassification(catalogId(a), cat.loaded ? info?.photoRevision : undefined);
  const sourceLocations = JSON.stringify(info?.roots.map(({ id, path }) => ({ id, path })) ?? []);
  const inventory = useMemo(() => copyInventory(a, availablePaths, JSON.parse(sourceLocations)), [
    a, availablePaths, sourceLocations,
  ]);
  const visible = useMemo(() => displayed(a), [a]);
  const mark = (p: Photo) => a.edits[p.sha]?.flag ?? "待处理";
  const counts = useMemo(() => {
    const totals = { 全部: all.length, 待处理: 0, 精选: 0, 排除: 0 };
    for (const photo of all) totals[a.edits[photo.sha]?.flag ?? "待处理"]++;
    return totals;
  }, [all, a.edits]);
  const [requested, request] = useState(false);
  const needSimilar = requested || rules.include.includes("相似候选") || rules.exclude.includes("相似候选");
  const [similarity, updateSimilarity] = useState<{key:string; hits:Set<string>; failed?:boolean}>();
  const signature = useMemo(()=>needSimilar ? JSON.stringify(all.filter(p=>!p.missing && p.perceptualV1)
    .map(({sha,perceptualV1})=>({sha,perceptualV1}))) : "",[all,needSimilar]);
  useEffect(()=>{
    if (!signature || signature===similarity?.key) return;
    const failed=()=>updateSimilarity({key:signature,hits:new Set(),failed:true});
    try {
      const worker = new Worker(new URL("./similar.worker.ts",import.meta.url),{type:"module"});
      worker.onmessage=e=>updateSimilarity({key:signature,hits:e.data});
      worker.onerror=failed;
      worker.postMessage(JSON.parse(signature));
      return ()=>worker.terminate();
    } catch {failed();}
  },[signature,similarity]);
  const similar = similarity?.key===signature && !similarity.failed ? similarity.hits : undefined;
  const waitingSimilar = needSimilar && !similar;
  const rows = useMemo(() => {
    const copies = new Map(inventory.duplicates.map(group => [group[0].sha,group.length]));
    return all.map(p => rowFor(p,a,decisions ?? {},ai.data,copies.get(p.sha) ?? (p.missing ? 0 : 1),!!similar?.has(p.sha)));
  }, [all,a,decisions,ai.data,inventory,similar]);
  const matches = useMemo(() => {
    const fresh = filter === "新增" ? new Set(cat.fresh) : null;
    const q = query.trim().toLowerCase();
    if (waitingSimilar && (rules.include.includes("相似候选") || rules.exclude.includes("相似候选"))) return evaluate([],rules);
    return evaluate(rows.filter(({p,text}) =>
      (filter === "全部" || filter === mark(p) || fresh?.has(p.sha)) &&
      (stars === "" || (a.edits[p.sha]?.stars ?? 0) === Number(stars)) && text.includes(q)),rules);
  }, [rows,a,cat.fresh,filter,query,stars,rules,waitingSimilar]);
  const list = useMemo(() => {
    const rank = new Map(a.picks.map((k, i) => [k, i]));
    const metadata = new Map(all.map((photo) => [photo.sha, effectiveMetadata(photo, a.confirmedMetadata?.[photo.sha])]));
    const date = (p: Photo) => metadata.get(p.sha)?.time ?? metadata.get(p.sha)?.day ?? "";
    return matches.result.slice().sort((x, y) =>
    sort === "文件名"
      ? x.path.localeCompare(y.path)
      : sort === "拍摄时间"
        ? Number(!date(x)) - Number(!date(y)) || date(x).localeCompare(date(y))
        : sort === "评分"
          ? (a.edits[y.sha]?.stars || 0) - (a.edits[x.sha]?.stars || 0)
          : sort === "导入时间"
            ? x.imported - y.imported
            : filter === "精选"
              ? rank.get(x.sha)! - rank.get(y.sha)!
              : 0,
    );
  }, [all, a, matches, filter, sort]);
  const selectedKeys = useMemo(() => new Set(selection), [selection]);
  const selected = useMemo(() => list.filter((p) => selectedKeys.has(p.sha)), [list, selectedKeys]);
  const focus = photos.get(target),
    detail = inspect.length > 0;
  const active = mode === 1 && a.order.includes(target) ? target : a.order[0] || "";
  const scroll = useRef<HTMLDivElement>(null);
  const returnTop = useRef<number | undefined>(undefined);
  const viewerBack = useRef<HTMLButtonElement>(null);
  const gridKey = key + ".scroll";
  useLayoutEffect(() => {
    if (detail) viewerBack.current?.focus();
    else if (returnTop.current !== undefined && scroll.current) {
      scroll.current.scrollTop = returnTop.current;
      returnTop.current = undefined;
      scroll.current.focus({ preventScroll: true });
    }
  }, [detail]);
  function clearSelection() {
    anchor.current = "";
    choose([]);
  }
  function selectMatches() {
    anchor.current = list[0]?.sha ?? "";
    choose(list.map((p) => p.sha));
  }
  function filterBy(patch: Partial<typeof view>) {
    change(patch);
    clearSelection();
    if (scroll.current) scroll.current.scrollTop = 0;
  }
  useEffect(()=>{
    if (jump && jump.album===a.id && jump.item.library===catalogId(a)) {
      filterBy({...jump.item.view,mode:0});
      organize(false); look([]); show("智能筛选"); setEditing(jump.item.name);
      if (inspector.current) inspector.current.scrollTop=0;
    }
  },[jump]);
  function save(b: Album, corrected?: Decisions) {
    if (a.cover && !b.cover) tell("原封面已退出展示，暂用第一张。可在编排中另选。");
    past.current = [...past.current.slice(-59), {album:a, decisions}];
    future.current = [];
    if (corrected && owner && owner.id !== b.id) write({...owner, classificationReview:corrected});
    if (!b.libraryId && corrected) write({...b,classificationReview:corrected});
    else if (!corrected) write(b);
  }
  function undo(redo = false) {
    const src = redo ? future : past,
      dst = redo ? past : future;
    const b = src.current.pop();
    if (b) {
      dst.current.push({album:a, decisions});
      tryLayout(undefined);
      if (owner && owner.id !== a.id && b.decisions !== decisions) write({...owner,classificationReview:b.decisions});
      write(b.album);
      tell(redo ? "已重做" : "已撤销");
    }
  }
  function edit(ps: Photo[], patch: Edit) {
    if (!ps.length) return;
    tell((patch.flag || "已更新") + " · " + ps.length + " 张");
    save(editPhotos(a, ps, patch));
  }
  function switchMode(m: number) {
    if (m === 1) { change({mode:0}); arrange(); return; }
    if (trial && m === 2) {
      show("模板");
      tell("先应用或取消模板试览");
      return;
    }
    change({ mode: m });
    organize(false);
    if (m === 1) setSection("页面设计");
    show(m === 1 ? "模板" : m===0?defaultPanel():"");
    look([]);
    clearSelection();
    returnTop.current = undefined;
    tryLayout(undefined);
    tell("");
  }
  function open(ps: Photo[]) {
    if (!ps.length) return;
    if (mode !== 0) change({ mode: 0 });
    if (!detail && mode === 0) returnTop.current = scroll.current?.scrollTop;
    point(ps[0].sha);
    look(ps.map((p) => p.sha));
    magnify(false);
    show("");
  }
  function step(n: number) {
    const i = list.findIndex((p) => p.sha === target);
    const p = list[i + n];
    if (p) open([p]);
  }
  function tag(ps: Photo[]) {
    setBatch(ps.map((p) => p.sha));
    show("标记");
  }
  const unavailable = all.filter((p) => p.missing).length;
  const affectedPhotos = removeId ? affected(a, raw, removeId) : [];
  const scanning = info?.roots.find((r) => r.id === info.runningRoot);
  const thumbnailing = info?.thumbnailRoot ? info.thumbnails[info.thumbnailRoot] : undefined;
  const task = scanning
    ? "正在扫描 · 已检查 " + scanning.scanned + " 个候选文件"
    : thumbnailing
      ? "正在生成预览 · " + (thumbnailing.generated + thumbnailing.reused) + " / " + thumbnailing.total
      : cat.scheduled ? "等待扫描" : "";
  const pic = (p: Photo, s = 256) => (
    <Picture library={catalogId(a)} p={p} size={s} generating={info?.thumbnailRoot === p.rootId} />
  );
  async function add() {
    try {
      const roots = await cat.bind(deep);
      if (!roots.length) return;
      save({
        ...a,
        roots: [...new Set([...a.roots, ...roots])],
        shallow: [...a.shallow.filter((r) => !roots.includes(r)), ...(deep ? [] : roots)],
      });
      cat.scan(roots);
      skipAnalysis(false);
      cat.setError("");
      show("");
      change({ filter: "全部", query: "", stars:"",rules:emptyRules });
    } catch (e) {
      cat.setError(String(e));
    }
  }
  const folder = (
    <>
      <label className="check">
        <input type="checkbox" checked={deep} onChange={(e) => recurse(e.target.checked)} />
        包含子文件夹
      </label>
      <button className="primary" onClick={add}>
        <Icon name="folder" />
        选择照片文件夹
      </button>
    </>
  );
  const toolbar = (ps: Photo[]) => (
    <div className="row actions">
      {(["精选", "排除", "待处理"] as const).map((flag, i) => (
        <button key={flag} title={flag + " · " + "PXU"[i]} onClick={() => edit(ps, { flag })}>
          {["✓ 精选", "× 排除", "↺ 待处理"][i]}
        </button>
      ))}
      <select aria-label="评分" value="" onChange={(e) => edit(ps, { stars: +e.target.value })}>
        <option disabled value="">
          ★ 评分
        </option>
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <option value={n} key={n}>
            {n ? "★".repeat(n) : "清除"}
          </option>
        ))}
      </select>
      <button onClick={() => tag(ps)}>标签</button>
    </div>
  );
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        (e.target instanceof HTMLElement && e.target.closest("input,textarea,select,[contenteditable]"))
      )
        return;
      const k = e.key.toLowerCase();
      if (removeId) {
        if (k === "escape") ask(0);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (k === "a" && mode === 0 && !detail && (!panel || panel==="智能筛选") && !organizing && list.length) {
          e.preventDefault();
          selectMatches();
        }
        if (k === "z") {
          e.preventDefault();
          if (!e.repeat) undo(e.shiftKey);
        }
        return;
      }
      if (k === "escape") {
        if (panel) show("");
        else if (detail) look([]);
        else if (organizing) organize(false);
        else clearSelection();
        return;
      }
      if (mode !== 0 || e.altKey || (e.repeat && !k.startsWith("arrow"))) return;
      if (organizing && !detail) return;
      const ps = detail ? (focus ? [focus] : []) : selected;
      if (detail && inspect.length > 1 && ["arrowleft", "arrowright"].includes(k))
        point(
          inspect[(inspect.indexOf(target) + (k === "arrowleft" ? -1 : 1) + inspect.length) % inspect.length],
        );
      if (!detail && k === "e") open(selected.slice(0, 1));
      if (!detail && k === "c" && selected.length >= 2 && selected.length <= 4) open(selected);
      if (k === "g") look([]);
      if (detail && inspect.length === 1 && ["arrowleft", "arrowright"].includes(k))
        step(k === "arrowleft" ? -1 : 1);
      if (["p", "x", "u"].includes(k)) edit(ps, { flag: k === "p" ? "精选" : k === "x" ? "排除" : "待处理" });
      if (/^[0-5]$/.test(k)) edit(ps, { stars: +k });
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  const ps = batch.map((k) => photos.get(k)).filter((p): p is Photo => !!p);
  const reset = () => filterBy({filter:"全部",query:"",stars:"",rules:emptyRules});
  const progress = ai.stats;
  const analyzing = indexActive(progress);
  const pending = progress && (progress.pending || progress.resumable || progress.failed);
  const advanced = Object.entries(rules).filter(([key,val]) => !["include","exclude"].includes(key) && val);
  const applied = rules.include.length || rules.exclude.length || advanced.length || filter!=="全部" || query || stars;
  function analysis() {
    if (!ai.ready) { go("设置"); return; }
    setAnalysisExpanded(true);
    show("来源");
  }
  return (
    <>
      <header className="top">
        <button className="title" onClick={() => show("影集信息")}>
          <strong>{a.title || "填写标题"}</strong>
          <small>{publishTarget?.origin || (mode === 2 ? "未绑定网站" : "本地影集")}　⌄</small>
        </button>
        <div className="seg">
          {modes.map((m, i) => (
            <button key={m} aria-pressed={mode === i} onClick={() => switchMode(i)}>
              <Icon name={(["grid", "layers", "cloud"] as const)[i]} />
              {m}
            </button>
          ))}
        </div>
        <div className="row">
          <button disabled={!past.current.length} title="撤销 Ctrl+Z" onClick={() => undo()}>
            ↶
          </button>
          <button disabled={!future.current.length} title="重做" onClick={() => undo(true)}>
            ↷
          </button>
          <button
            onClick={() => {
              write(a);
              tell("工作稿 · " + a.picks.length + " 张精选");
            }}
            disabled={saving}
            title="保存工作稿"
          >
            {failed ? "保存失败" : saving ? "正在保存" : "✓ 已保存"}
          </button>
        </div>
      </header>
      {!!unavailable && cat.loaded && (
        <div role="alert">
          {unavailable} 张文件暂不可用，判断与编排已保留。
          <button onClick={() => show("来源")}>重试或添加新位置</button>
        </div>
      )}
      {cat.error && (
        <div role="alert">
          {cat.error}
          <button
            onClick={() => {
              cat.setError("");
              cat.scan();
            }}
          >
            重试
          </button>
        </div>
      )}
      <div className="body">
        <div className="canvas">
          {mode === 0 && (
            <>
              {!detail && (
                <>
                  <div className="bar">
                    <button onClick={() => show("来源")}>
                      <Icon name="folder" />
                      {a.roots.length} 个文件夹 · 管理来源
                    </button>
                    <button aria-pressed={organizing} onClick={() => {
                      organize(!organizing);
                      show("");
                      clearSelection();
                      if (scroll.current) scroll.current.scrollTop = 0;
                    }}>{organizing ? "← 返回选片" : "智能整理"}</button>
                    {!organizing && !!all.length && <button aria-pressed={panel==="智能筛选"}
                      onClick={togglePanel}>智能筛选 · {list.length}</button>}
                    {organizing && <button onClick={() => show("AI")}>查看相似作品</button>}
                    {cat.loaded && a.roots.length > 0 && <small>
                      {inventory.paths} 个文件路径 · {all.length} 件作品 · {inventory.duplicates.length} 个完全重复组
                    </small>}
                    {!organizing && cat.fresh.some((k) => photos.has(k)) && (
                      <button
                        onClick={() => filterBy({ filter: "新增", query: "", stars: "" })}
                      >
                        新增 {cat.fresh.filter((k) => photos.has(k)).length} 张
                      </button>
                    )}
                    <span className="grow" />
                    {a.picks.length ? (
                      <button className="primary" onClick={() => switchMode(1)}>
                        编排精选 · {a.picks.length} 张 →
                      </button>
                    ) : null}
                  </div>
                  {!organizing && !!(a.roots.length || all.length) && (
                    <div className="bar filters">
                      {filters.map((f) => (
                        <button
                          key={f}
                          aria-pressed={f === filter}
                          onClick={() => filterBy({ filter: f })}
                        >
                          {f}{" "}
                          <small>{counts[f]}</small>
                        </button>
                      ))}
                      <span className="grow" />
                      <button onClick={selectMatches} disabled={!list.length || selected.length === list.length} title="Ctrl+A">
                        全选匹配
                      </button>
                      <input
                        placeholder="搜索文件、日期、标签"
                        value={query}
                        onChange={(e) => filterBy({ query: e.target.value })}
                      />
                      <select aria-label="筛选星级" value={stars} onChange={(e) => filterBy({ stars: e.target.value })}>
                        <option value="">全部星级</option>
                        <option value="0">未评分</option>
                        {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} 星</option>)}
                      </select>
                      <select
                        aria-label="查看排序"
                        value={sort}
                        onChange={(e) => change({ sort: e.target.value })}
                      >
                        {["精选顺序", "文件名", "拍摄时间", "评分", "导入时间"].map((s) => (
                          <option value={s} key={s}>
                            {s === "精选顺序" && filter !== "精选" ? "查看 · 默认" : "查看 · " + s}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {!organizing && !!all.length && !task && (analyzing || (!skip && !!pending)) && (
                    <div className="bar batch">
                      {analyzing ? <button onClick={analysis}>分析中 · {progress?.processed} / {progress?.total} · 查看进度</button> : <>
                        <small>当前影集 · {all.length} 件作品，分析后可按内容筛选</small>
                        <button disabled={ai.busy || progress?.workerBusy || !cat.loaded || cat.paused}
                          onClick={()=>ai.ready ? ai.analyze(all) : go("设置")}>
                          {ai.ready ? progress?.resumable ? "继续上次分析" : "开始智能分析" : "设置本地 AI"}</button>
                        <button onClick={()=>skipAnalysis(true)}>跳过</button>
                      </>}
                    </div>
                  )}
                  {!organizing && ai.error && panel!=="智能筛选" && <p role="alert">{ai.error}</p>}
                  {!organizing && !!applied && <div className="bar filters smart-chips">
                    <button onClick={reset}>清空条件</button>
                    {(["include","exclude"] as const).map(kind=>rules[kind].map(t=>
                      <button key={kind+t} onClick={()=>filterBy({rules:toggle(rules,t,kind)})}>{kind==="exclude"?"排除 ":""}{t} ×</button>))}
                    {advanced.map(([key,val])=><button key={key} onClick={()=>filterBy({rules:{...rules,[key]:undefined}})}>
                      {({omit:"排除成员",all:"全部满足",minMB:"最小 MB",maxMB:"最大 MB",minWidth:"最小宽度",maxWidth:"最大宽度",from:"起日",to:"止日",camera:"设备",tag:"标签"} as Record<string,string>)[key]} {String(Array.isArray(val)?val.length:val===true?"":val)} ×
                    </button>)}
                  </div>}
                  {!organizing && !!selected.length && (
                    <div className="bar batch" role="group" aria-label="批量操作">
                      <b aria-live="polite">已选 {selected.length} 张</b>
                      {toolbar(selected)}
                      <button onClick={()=>show("纠正分类")}>纠正分类</button>
                      <button onClick={() => open(selected.slice(0, 1))}>大图</button>
                      <button
                        disabled={selected.length < 2 || selected.length > 4}
                        onClick={() => open(selected)}
                      >
                        对比
                      </button>
                      <span className="grow" />
                      <button onClick={clearSelection}>取消选择</button>
                    </div>
                  )}
                </>
              )}
              <div
                ref={scroll}
                className="scroll"
                tabIndex={-1}
                style={{ display: detail ? "none" : "block" }}
              >
                {organizing ? (
                  <Curation album={a} duplicates={inventory.duplicates} photos={all} sources={info?.roots ?? []}
                    ready={cat.loaded && !info?.runningRoot && !cat.scheduled} compare={open}
                    createTopic={createTopic} canCreate={!saving && !failed}
                    save={(album, message) => { save(album); tell(message); }} />
                ) : !a.roots.length && !all.length ? (
                  <div className="empty">
                    <Icon name="folder" />
                    <h2>为「{a.title}」选择照片</h2>
                    <p>仅在指定文件夹内查找照片，原片留在原处。</p>
                    {folder}
                  </div>
                ) : !list.length ? (
                  <div className="empty">
                    <h2>{task || (!cat.loaded ? "正在读取索引" : waitingSimilar ? (similarity?.failed?"相似计算未完成，请重试":"正在计算相似作品") : all.length ? "当前筛选没有匹配照片" : "此影集暂无已入库照片")}</h2>
                    <button
                      onClick={() => {
                        reset();
                        show("来源");
                      }}
                    >
                      查看全部与管理来源
                    </button>
                  </div>
                ) : (
                  <PhotoGrid list={list} size={size} loaded={cat.loaded} storageKey={gridKey}>
                    {(p, i) => {
                      const k = p.sha,
                        e = a.edits[k] ?? {};
                      return (
                        <article
                          key={k}
                          className={"tile " + (selectedKeys.has(k) ? "chosen" : "")}
                          data-flag={mark(p)}
                          onContextMenu={(ev) => {
                            ev.preventDefault();
                            tag([p]);
                          }}
                        >
                          <button
                            className="frame"
                            title={p.path}
                            aria-label={file(p) + " · " + mark(p)}
                            aria-pressed={selectedKeys.has(k)}
                            onDoubleClick={() => open([p])}
                            onClick={(ev) => {
                              const start = ev.shiftKey ? list.findIndex((x) => x.sha === anchor.current) : -1;
                              if (start < 0) anchor.current = k;
                              choose(
                                ev.shiftKey && start >= 0
                                  ? list.slice(Math.min(i, start), Math.max(i, start) + 1).map((x) => x.sha)
                                  : ev.ctrlKey || ev.metaKey
                                    ? selection.includes(k)
                                      ? selection.filter((x) => x !== k)
                                      : [...selection, k]
                                    : [k],
                              );
                              point(k);
                            }}
                          >
                            {pic(p, size > 270 ? 640 : 256)}
                            {selectedKeys.has(k) && (
                              <span className="selection-check" aria-hidden>
                                ✓
                              </span>
                            )}
                            {mark(p) !== "待处理" && (
                              <b className={mark(p) === "精选" ? "pick" : "reject"}>
                                {mark(p) === "精选" ? "✓ 精选" : "× 排除"}
                              </b>
                            )}
                          </button>
                          <div className="caption">
                            <span title={p.path}>{shortName(file(p))}</span>
                            <small>
                              {p.missing ? "不可用" : e.tag} {e.stars ? "★ " + e.stars : ""}
                            </small>
                          </div>
                        </article>
                      );
                    }}
                  </PhotoGrid>
                )}
              </div>
              {detail && (
                <>
                  <div className="bar">
                    <button ref={viewerBack} onClick={() => look([])}>{organizing ? "← 智能整理" : "← 网格"}</button>
                    {focus && toolbar([focus])}
                    <button onClick={() => magnify(!zoom)}>{zoom ? "适应" : "放大"}</button>
                  </div>
                  <div
                    className={"viewer " + (zoom ? "zoom" : "")}
                    style={{ gridTemplateColumns: inspect.length === 1 ? "1fr" : "1fr 1fr" }}
                  >
                    {inspect.map((k) => {
                      const p = photos.get(k);
                      return p ? (
                        <button key={k} aria-pressed={k === target} onClick={() => point(k)}>
                          {pic(p, 1280)}
                          <small>
                            {file(p)} · {mark(p)}　{a.edits[k]?.stars || 0} ★
                          </small>
                        </button>
                      ) : (
                        <p key={k}>文件暂时不可用</p>
                      );
                    })}
                  </div>
                  <div className="film">
                    {list
                      .slice(
                        Math.max(0, list.findIndex((p) => p.sha === target) - 12),
                        Math.max(25, list.findIndex((p) => p.sha === target) + 13),
                      )
                      .map((p) => (
                        <button key={p.sha} aria-pressed={p.sha === target} onClick={() => open([p])}>
                          {pic(p)}
                        </button>
                      ))}
                  </div>
                </>
              )}
            </>
          )}
          {mode === 1 && (
            <>
              <div className="bar">
                <button onClick={() => show(panel === "模板" ? "" : "模板")}>
                  {trial || a.layout} · 模板与微调
                </button>
                <button onClick={() => phone(!narrow)}>{narrow ? "桌面" : "窄屏"}预览</button>
                <small>{visible.length} 张 · 本地试览</small>
                <span className="grow" />
                <button
                  className="primary"
                  disabled={!!trial || !visible.length}
                  onClick={() => switchMode(2)}
                >
                  准备上传 →
                </button>
              </div>
              <div className="scroll preview">
                {visible.length ? (
                  <Gallery
                    a={{ ...a, layout: trial || a.layout }}
                    map={photos}
                    selected={active}
                    select={(k) => {
                      point(k);
                      inspectSection("照片编排");
                    }}
                    narrow={narrow}
                  />
                ) : (
                  <div className="empty">
                    暂无展示照片，可恢复隐藏项目或继续选片
                    <button onClick={() => switchMode(0)}>返回选片</button>
                  </div>
                )}
              </div>
            </>
          )}
          {mode === 2 && (
            <div className="scroll">
              <Publish studio={arrange}
                a={a}
                map={photos}
                target={publishTarget}
                onTargetChange={() => setPublishTarget(draftTarget(a.id))}
                revision={info?.photoRevision}
                ready={cat.loaded && !task && !saving && !failed}
                back={() => switchMode(1)}
                home={() => go("我的网站")}
              />
            </div>
          )}
        </div>
        {panel && (
          <aside ref={inspector} key={panel} className="panel" data-panel={panel}>
            <div className="row heading">
              <h2>{panel === "AI" ? "✦ AI 助手" : panel === "模板" ? "模板与微调" : panel}</h2>
              <span className="grow" />
              <button title="关闭面板" onClick={() => panel==="智能筛选"?togglePanel():show("")}>
                ×
              </button>
            </div>
            {(panel === "智能筛选" || panel==="纠正分类") && <SmartPanel
              reviewing={panel==="纠正分类"} switchPanel={()=>show(panel==="纠正分类"?"智能筛选":"纠正分类")}
              editing={editing} setEditing={setEditing} similar={similar?"ready":similarity?.failed && similarity.key===signature?"failed":waitingSimilar?"busy":"idle"}
              request={()=>{request(true);updateSimilarity(undefined);}} a={a} albums={albums} review={decisions??{}}
              save={save} other={write} correct={d=>save(a,d)} selected={selected} results={list}
              counts={matches.counts} paths={matches.paths} ai={ai} view={{filter,query,stars,sort,rules}}
              apply={filterBy} reset={reset} create={createTopic} disabled={saving||failed||!!task||!cat.loaded||waitingSimilar}
              analyze={analysis} history={undo} />}
            {panel === "模板" && (
              <Design
                section={section}
                switchSection={inspectSection}
                a={a}
                map={photos}
                selected={active}
                select={point}
                save={save}
                trial={trial}
                tryLayout={tryLayout}
              />
            )}
            {panel === "影集信息" && (
              <>
                <label>
                  名称
                  <input value={a.title} onChange={(e) => save({ ...a, title: e.target.value })} />
                </label>
                <label>
                  描述
                  <textarea
                    value={a.description}
                    onChange={(e) => save({ ...a, description: e.target.value })}
                  />
                </label>
                <button onClick={() => show("来源")}>管理来源</button>
                {a.libraryId && <button onClick={() => go(a.libraryId!)}>返回原图库影集</button>}
                <button onClick={() => switchMode(1)}>编排与封面</button>
                {deleteDraft && !publishTarget && <button onClick={deleteDraft} disabled={saving || failed}>
                  删除此本机工作稿
                </button>}
              </>
            )}
            {panel === "来源" && (
              <>
                {folder}
                {a.libraryId && <p>此影集共用图库索引。移除来源只改变此影集的选片范围。</p>}
                <button onClick={() => cat.scan()}>立即刷新</button>
                {task && <button onClick={cat.pause}>暂停</button>}
                {!task && cat.paused && <button onClick={cat.resume}>继续</button>}
                <p>{cat.paused ? "已暂停，继续后自动检查新增照片。" : "点击立即刷新检查已确认的来源，按文件内容去重。"}</p>
                {info?.roots
                  .filter((r) => a.roots.includes(r.id))
                  .map((r) => {
                    const preview = info.thumbnails[r.id];
                    return (
                    <div key={r.id} className="note">
                      <b>{r.path.replace(/^\\\\\?\\/, "")}</b>
                      <p>
                        {r.message ||
                          (
                            {
                              complete: "扫描完成",
                              ready: "待扫描",
                              offline: "来源离线",
                              error: "扫描出错",
                              scanning: "扫描中",
                              paused: "已暂停",
                            } as Record<string, string>
                          )[r.status] ||
                          r.status}{" "}
                        {" · 已入库 "}{r.present}{" 张 · 已跳过 "}{r.skipped}
                        {" · 无效 "}{r.invalid}{" · 缺失 "}{r.missing}{" · 暂不可读 "}{r.unavailable}
                      </p>
                      <p>
                        {preview
                          ? `可浏览预览 ${preview.generated + preview.reused} · 预览失败 ${preview.failed}`
                          : "预览数量待检查"}
                      </p>
                      {!!r.skipped && <p>跳过未支持的照片格式（如 TIFF、RAW）或链接。</p>}
                      <small>{a.shallow.includes(r.id) ? "仅本层" : "包含子文件夹"}</small>
                      <div className="row">
                        <button onClick={() => cat.scan([r.id])}>重试扫描</button>
                        {r.present > 0 && (!preview || preview.failed > 0) && (
                          <button disabled={info.busy} onClick={() => void cat.retryPreviews(r.id)}>
                            {preview ? "重试预览" : "检查并重试预览"}
                          </button>
                        )}
                        <button disabled={!cat.loaded || !!task} onClick={() => ask(r.id)}>
                          移除来源
                        </button>
                      </div>
                    </div>
                    );
                  })}
                <LibraryAnalysis setup={() => go("设置")} a={a} all={all} allowIndex={cat.loaded && !task && !cat.paused} expanded={analysisExpanded} />
              </>
            )}
            {panel === "标记" && ps.length > 0 && (
              <>
                {ps.length === 1 && (
                  <>
                    {pic(ps[0], 640)}
                    <p>
                      {ps[0].path} · {ps[0].capturedAt || "无拍摄时间"}
                    </p>
                    <MetadataConfirmation key={JSON.stringify([ps[0].sha, a.confirmedMetadata?.[ps[0].sha]])}
                      album={a} photo={ps[0]} save={save} />
                    <button onClick={() => open(ps)}>查看大图</button>
                  </>
                )}
                {toolbar(ps)}
                <label>
                  标签 · {ps.length} 张
                  <input
                    autoFocus
                    key={batch.join()}
                    defaultValue={ps.length === 1 ? a.edits[batch[0]]?.tag : ""}
                    placeholder="键入后按 Enter"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        edit(ps, { tag: e.currentTarget.value });
                        show("");
                      }
                    }}
                  />
                </label>
              </>
            )}
            {panel === "AI" && (
              <Assistant
                setup={() => go("设置")}
                key={a.id}
                a={a}
                all={all}
                indexed={availablePaths}
                scoped={
                  organizing
                    ? all
                    : mode
                    ? visible.map((k) => photos.get(k)!)
                    : detail
                      ? inspect.flatMap((k) => photos.get(k) ?? [])
                      : selected.length
                        ? selected
                        : list
                }
                edit={edit}
                open={open}
                save={save}
                openAnalysis={() => {
                  setAnalysisExpanded(true);
                  show("来源");
                }}
              />
            )}
          </aside>
        )}
      </div>
      <footer>
        <small role="status">
          {mode === 0 ? `当前筛选 ${list.length} 张 · 图库 ${all.length} 张` : `图库 ${all.length} 张`}
          {" · 精选 "}{a.picks.length}{" · "}{notice || "P 精选　X 排除　U 待处理"}
        </small>
        <span className="grow" />
        {mode === 0 && !detail && (
          <input
            title="缩略图大小"
            type="range"
            min={168}
            max={360}
            value={size}
            onChange={(e) => change({ size: +e.target.value })}
          />
        )}
        {task && <small role="status">{task}</small>}
        <button onClick={() => show("来源")}>来源与任务</button>
        <button className="bubble" onClick={() => show(panel === "AI" ? "" : "AI")}>
          ✦ AI
        </button>
      </footer>
      {!!removeId && (
        <div className="shade">
          <div role="dialog" className="sheet">
            <h2>移除这个来源？</h2>
            <p>
              仅影响本影集 {affectedPhotos.length} 张，其中精选{" "}
              {affectedPhotos.filter((p) => a.picks.includes(p.sha)).length} 张，正在展示{" "}
              {affectedPhotos.filter((p) => visible.includes(p.sha)).length}{" "}
              张。磁盘原图、其他影集与线上快照保持不变。
            </p>
            <div className="row">
              {[true, false].map((keep) => (
                <button
                  key={String(keep)}
                  className={keep ? "primary" : ""}
                  onClick={() => {
                    save(remove(a, raw, removeId, keep));
                    ask(0);
                    choose([]);
                    look([]);
                  }}
                >
                  {keep ? "移除来源，保留精选" : "连同精选一并移除"}
                </button>
              ))}
              <button onClick={() => ask(0)}>取消</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
