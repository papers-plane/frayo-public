import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { aiMessage, indexActive, type LibraryAiStatus } from "../libraryAi";
import { catalogId, type Album, type Photo } from "./model";
import { storeSmart, appendToAlbum, decide, facets, labels, sameView, toggle, type Decisions, type Rules, type SmartAlbum, type Suggestions } from "./classification";
import { modelIssue, type Health } from "./Assistant";

export function useClassification(library: string, revision?: string) {
  const [data, set] = useState<Suggestions>({ version: "", items: {} });
  const [error, fail] = useState("");
  const [stats, update] = useState<LibraryAiStatus>();
  const [health, check] = useState<Health>();
  const [busy, wait] = useState(false);
  const serial = useRef(0);
  const watching = useRef(false);
  const incomplete = useRef(false);
  const rpc = <T,>(op: string, fields = {}) => invoke<T>("semantic_library", {library, request:{op,...fields}});
  async function refresh(refresh: boolean) {
    const id = ++serial.current;
    wait(refresh);
    fail("");
    try {
      const res = await rpc<Suggestions>("classify", { refresh });
      if (id === serial.current) {set(res); incomplete.current=Object.values(res.items).some(i=>!Object.keys(i.scores).length);}
    } catch (e) {
      if (id === serial.current) fail(aiMessage(String(e)));
    } finally {
      if (id === serial.current) wait(false);
    }
  }
  useEffect(() => {
    if (!revision) return;
    const loaded=refresh(false);
    let lastCount=-1;
    let retryAt=0;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const [h,s] = await Promise.all([invoke<Health>("ai_worker_health"),rpc<LibraryAiStatus>("status")]);
        if (!live) return;
        update(s);
        check(h);
        await loaded;
        if (!live) return;
        if (lastCount>=0 && lastCount!==s.processed) watching.current=true;
        lastCount=s.processed;
        if (indexActive(s)) watching.current = true;
        else if ((watching.current || incomplete.current) && h.status==="ready" && h.backend!=="mock" &&
          !modelIssue(h) && !s.workerBusy && !s.resumable && Date.now()>retryAt) {
          watching.current = false;
          if (s.processed && s.state !== "cancelled") {
            retryAt=Date.now()+30000;
            incomplete.current=true;
            await refresh(true);
            if (!incomplete.current) retryAt=0;
          }
        }
      } catch (e) {
        if (live) fail(aiMessage(String(e)));
      } finally {
        if (live) timer = setTimeout(poll, 1800);
      }
    }
    void poll();
    return () => { live = false; serial.current++; clearTimeout(timer); };
  }, [library, revision]);
  const ready = health?.status === "ready" && health.backend !== "mock" && !modelIssue(health);
  async function analyze(photos: Photo[]) {
    wait(true);
    fail("");
    try {
      const scope = photos.filter(p => !p.missing).map(p => [p.rootId,p.path,p.sha]);
      if (stats?.resumable) await rpc("resume");
      else await rpc("start",{scope,batch:4,retry:!!stats?.failed});
      watching.current = true;
    } catch (e) { fail(aiMessage(String(e))); }
    finally { wait(false); }
  }
  return {data, ready, stats, busy, error, refresh, analyze};
}

type Props = {
  reviewing:boolean; switchPanel:()=>void; editing:string; setEditing:(name:string)=>void;
  similar:"ready"|"failed"|"idle"|"busy"; request:()=>void;
  a: Album; albums: Album[]; review: Decisions; save: (a: Album) => void; other: (a: Album) => void;
  correct: (d: Decisions) => void; selected: Photo[]; results: Photo[];
  counts: Map<string,number>; paths: number; ai: ReturnType<typeof useClassification>;
  view: SmartAlbum["view"]; apply: (v: Partial<SmartAlbum["view"]>) => void; reset: () => void;
  create: (title: string, members: Photo[], cover: string) => Promise<void>; disabled: boolean;
  analyze: () => void; history: (redo?:boolean) => void;
};
export function SmartPanel({reviewing,switchPanel,editing,setEditing,similar,request,a,albums,review,save,other,correct,selected,results,counts,paths,ai,view,apply,reset,create,disabled,analyze,history}:Props) {
  const [exclude, invert] = useState(false);
  const [name, title] = useState("");
  const [target, choose] = useState("");
  const [tag, label] = useState("");
  const [notice, tell] = useState("");
  const [pending, wait] = useState(false);
  const [deleting,confirm] = useState("");
  const items=a.smartAlbums??[];
  const current=items.find(i=>i.name===editing && i.library===catalogId(a) && i.version===1);
  const {rules} = view;
  const library = catalogId(a);
  const update = (patch:Partial<Rules>) => apply({rules:{...rules,...patch}});
  const sample = selected[0];
  const suggestion = sample && ai.data.items[sample.sha.toLowerCase()];
  const targets = albums.filter(b=> b.id!==a.id && catalogId(b)===library);
  const keys = useMemo(()=>new Set(results.map(p=>p.sha)),[results]);
  const fields = {camera:"相机品牌或型号",tag:"标签包含",from:"拍摄起日",to:"拍摄止日",minWidth:"最小宽度 px",maxWidth:"最大宽度 px",minMB:"最小 MB",maxMB:"最大 MB"};
  const chosen = results.filter(p=> !p.missing);
  const destination = targets.find(b=>b.id===target);
  function commit(next:SmartAlbum,original?:SmartAlbum){
    try {
      save({...a,smartAlbums:storeSmart(items,next,original)});
      setEditing(next.name.trim()); title(""); confirm(""); tell("已更新智能影集");
    } catch(e) {tell(String(e));}
  }
  return <>
    <button onClick={switchPanel}>{reviewing?"返回智能筛选":"纠正分类 · 已选 "+selected.length+" 件"}</button>
    {!reviewing && <>
    <strong role="status">匹配 {results.length} 件作品 · {paths} 个路径</strong>
    <div className="row">
      <button onClick={reset}>一键清空</button>
      <button onClick={analyze}>{ai.ready?"分析与进度":"设置本地 AI"}</button>
      <button disabled={!ai.ready || ai.busy || ai.stats?.workerBusy || !ai.stats?.processed} onClick={()=>ai.refresh(true)}>刷新分类</button>
    </div>
    {ai.busy && <p role="status">正在处理本地分析…</p>}
    {ai.error && <p role="alert">{ai.error}</p>}
    </>}
    {reviewing ? <details open>
      <summary>纠正分类 · 已选 {selected.length} 件</summary>
      {!sample ? <p>先在网格选择作品，按 Ctrl 可多选。</p> : <>
        <p>首件建议 · {suggestion?.tags.join("、") || "暂无"}。以下操作作用于所选作品，同图库共享。</p>
        <small>{Object.entries(suggestion?.scores ?? {}).filter(([k])=>suggestion?.tags.includes(k)).map(([k,v])=>k+" "+v.toFixed(3)).join(" · ")} 相关分数不代表概率</small>
        <p>人工保留 · {review[sample.sha]?.include.join("、") || "无"}　拒绝 · {review[sample.sha]?.reject.join("、") || "无"}</p>
        <label>添加或纠正标签<input value={tag} maxLength={48} list="smart-tags" onChange={e=>label(e.target.value)}/></label>
        <datalist id="smart-tags">{[...new Set([...labels,"未确定",...review[sample.sha]?.include??[],...review[sample.sha]?.reject??[]])].map(t=><option key={t}>{t}</option>)}</datalist>
        <div className="row">{(["include","reject","restore"] as const).map((action,i)=>
          <button key={action} disabled={!tag.trim()} onClick={()=>correct(decide(review,selected,tag,action))}>{["添加 / 确认","删除 / 拒绝","恢复建议"][i]}</button>)}</div>
      </>}
      <div className="row"><button onClick={()=>history()}>撤销</button><button onClick={()=>history(true)}>重做</button></div>
    </details> : <>
    <details open={!!current || undefined}>
      <summary>智能影集与保存结果</summary>
      {a.smartAlbums?.map(item=>{
        if(item.version!==1 || item.library!==library) return null;
        const kept=item.members.filter(k=>keys.has(k)).length;
        return <div key={item.name} className="row">
          <button disabled={item.version!==1 || item.library!==library} aria-pressed={current===item} onClick={()=>{apply(item.view);setEditing(item.name);confirm("");title("");tell("");}}>{item.pinned?"★ ":""}{item.name}</button>
          {item.version===1 && item.library===library && sameView(item.view,view) && <small>较保存时 +{results.length-kept} / −{item.members.length-kept}</small>}
        </div>;
      })}
      <p>智能影集只保存筛选规则，重新打开时动态匹配，不改变精选或发布。</p>
      <label>影集名称<input maxLength={64} value={name} onChange={e=>title(e.target.value)}/></label>
      {current && <fieldset disabled={disabled}>
        <legend>{current.name} · {sameView(current.view,view)?"原规则":"规则已调整"}</legend>
        <div className="row">
          <button disabled={view.filter==="新增"} onClick={()=>commit({...current,view,members:[...keys]},current)}>更新规则与基线</button>
          <button disabled={!name.trim()} onClick={()=>commit({...current,name},current)}>重命名</button>
          <button disabled={!name.trim()} onClick={()=>commit({...current,name,pinned:false})}>复制原规则</button>
          <button onClick={()=>commit({...current,pinned:!current.pinned},current)}>{current.pinned?"取消置顶":"置顶"}</button>
          <button onClick={()=>confirm(current.name)}>删除规则</button>
        </div>
        {deleting===current.name && <div className="row">
          <small>只删除此规则，保留照片及精选。</small>
          <button onClick={()=>{save({...a,smartAlbums:items.filter(i=>i!==current)});setEditing("");confirm("");tell("已删除，可撤销");}}>确认删除</button>
          <button onClick={()=>confirm("")}>取消</button>
        </div>}
      </fieldset>}
      <button disabled={!selected.length} onClick={()=>update({omit:[...new Set([...rules.omit??[],...selected.map(p=>p.sha)])]})}>排除所选成员 · {selected.length}</button>
      {!!rules.omit?.length && <button onClick={()=>update({omit:undefined})}>恢复排除的 {rules.omit.length} 件</button>}
      <small>排除仅用于当前筛选，保存或更新规则后生效。</small>
      <div className="row">
        <button disabled={disabled || !name.trim() || view.filter==="新增" || a.smartAlbums?.some(x=>x.name===name.trim())}
          onClick={()=>commit({name:name.trim(),version:1,library,members:[...keys],view})}>保存智能影集</button>
        <button disabled={disabled || pending || !name.trim() || !chosen.length} onClick={async()=>{
          wait(true);
          try { await create(name.trim(),chosen,chosen[0].sha); } catch(e) { tell(String(e)); } finally {wait(false);}
        }}>固定为普通影集 · {chosen.length}</button>
      </div>
      <select aria-label="目标影集" value={target} onChange={e=>choose(e.target.value)}>
        <option value="">同图库已有影集</option>{targets.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}
      </select>
      <button disabled={disabled || !destination || !selected.some(p=>!p.missing)} onClick={()=>{
        if (!destination) return;
        const next = appendToAlbum(a,destination,selected);
        other(next);
        tell("已向「"+destination.title+"」添加 "+(next.picks.length-destination.picks.length)+" 件");
      }}>添加所选 · {selected.filter(p=>!p.missing).length}</button>
      <p role="status">{notice}</p>
    </details>
    <div className="seg">
      <button aria-pressed={!exclude} onClick={()=>invert(false)}>包含</button>
      <button aria-pressed={exclude} onClick={()=>invert(true)}>排除</button>
    </div>
    <small>跨组同时满足，组内默认任一。数字为保留其他组条件时的作品数。</small>
    <label className="check"><input type="checkbox" checked={!!rules.all} onChange={e=>update({all:e.target.checked})}/>组内也要全部满足</label>
    {Object.entries(facets).map(([group,values])=><section key={group}>
      <h3>{group}</h3>
      <div className="choices">{values.map(t=>t==="相似候选" && similar!=="ready" ?
        <button key={t} disabled={similar==="busy"} onClick={request}>{similar==="failed"?"重试相似计算":similar==="busy"?"正在计算相似候选…":"计算相似候选"}</button>
        : <button key={t} aria-pressed={rules.include.includes(t)||rules.exclude.includes(t)}
        onClick={()=>update(toggle(rules,t,exclude?"exclude":"include"))}>
        {rules.exclude.includes(t)?"排除 ":""}{t} <small>{counts.get(t)??0}</small>
      </button>)}</div>
    </section>)}
    <details>
      <summary>设备、文字、日期与数值范围</summary>
      {(Object.keys(fields) as (keyof typeof fields)[]).map(k=><label key={k}>{fields[k]}
        <input type={k==="from"||k==="to"?"date":k==="tag"||k==="camera"?"text":"number"} min="0"
          value={rules[k]??""} onChange={e=>update({[k]:e.target.value})}/>
      </label>)}
    </details>
    </>}
  </>;
}
