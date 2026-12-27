import {useRef,useState,useEffect} from "react";
import {included,withScope} from "./deliveryScope";
import {referenced,type Record4} from "./store";
import type {Site} from "./types";
import "./handoff.css";

export function DeliveryDialog({site,snapshot,save,close,confirm,edit}:{
  site:Site;snapshot?:Record4;save:boolean;close:()=>void;confirm:(s:Site)=>Promise<void>;edit:()=>void
}){
  const ref=useRef<HTMLDialogElement>(null);
  const source=snapshot?.site??site;
  const [ids,select]=useState(()=>new Set(source.pages.filter(included).map(p=>p.id)));
  const [error,fail]=useState("");
  const [pending,wait]=useState(false);
  useEffect(()=>{
    const d=ref.current!;
    d.showModal();
    return ()=>d.close();
  },[]);
  const pages=source.pages.filter(p=>ids.has(p.id));
  const omitted=site.pages.filter(p=>!ids.has(p.id));
  const media=referenced({...source,pages}).media;
  const drafts=omitted.filter(p=>!included(p));
  const invalidHome=!!source.home&&!ids.has(source.home);
  async function finish(){
    wait(true);
    try{await confirm(snapshot?source:withScope(source,ids));close()}
    catch(e){fail(e instanceof Error?e.message:"操作失败，请检查页面与照片后重试。");wait(false)}
  }
  return <dialog aria-label="确认交付范围" ref={ref} className="fr-handoff" onCancel={e=>{e.preventDefault();if(!pending)close()}}>
    <h2>{save?"保存历史版本":"导出 HTML"} · {source.title}</h2>
    <p>{snapshot?"历史版本 "+snapshot.revision:"当前工作稿"} · 包含 {pages.length} 页、{media.length} 张图片 · 未纳入草稿 {drafts.length} 页</p>
    {omitted.length>0&&<p role="status"><strong>{snapshot?"当前稿中不在此版本里的页面":"本次不包含"}</strong>　{omitted.map(p=>p.title||"未命名").join("、")}</p>}
    <div className="fr-pages">
    {source.pages.map(p=><label key={p.id}>
      <input type="checkbox" checked={ids.has(p.id)} disabled={pending||!!snapshot} onChange={e=>{
        const next=new Set(ids);
        if(e.target.checked)next.add(p.id);else next.delete(p.id);
        select(next);fail("");
      }}/>
      {p.title||"未命名"}{p.id===source.home?" · 首页":""}{!included(p)?" · 草稿":""}{p.nav===false?" · 不在导航":""}
    </label>)}
    </div>
    <p>{snapshot?"历史版本不可修改。如需调整，请从当前稿导出。":save?"勾选的页面将记入工作稿的发布范围。仅保存到本机，不上传。":"勾选仅用于这次导出，不会修改工作稿或发布范围。"}</p>
    {!save&&<p>HTML 内含照片预览，收到文件的人都能查看。隐藏导航不会限制访问。</p>}
    {invalidHome&&<p role="alert">需纳入首页，或先回到编辑器更换首页。</p>}
    {error&&<p role="alert">{error}</p>}
    <div className="fr-actions">
      <button disabled={pending} onClick={close}>取消</button>
      {snapshot&&<button disabled={pending} onClick={edit}>调整当前稿导出范围</button>}
      <button className="primary" disabled={pending||!pages.length||invalidHome} onClick={()=>void finish()}>
        {pending?"处理中…":save?"确认保存":"确认导出"}
      </button>
    </div>
  </dialog>
}
