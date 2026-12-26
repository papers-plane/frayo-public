import {exportEdition} from "./exportEdition";
import {ReusePhotos} from "./ReusePhotos";
import {useState,useRef,useEffect} from "react";
import {PhotoPicker} from "./PhotoPicker";
import {PreviewButton} from "./PreviewButton";
import {catalog,referenced} from "./store";
import {importStory} from "./importStory";
import {type Album} from "../studio/model";

import {Reader} from "./Renderer";
import {Editor} from "./Editor";
import {example,names} from "./examples";
import {load,store,validate,publishable,type Record4} from "./store";
import {uid,type Site,type Device} from "./types";
import {BrandMark} from "../studio/ui";

export function Creative({albums,exit,dark}:{albums:Album[];exit:()=>void;dark:boolean}){
 const [index,switchTo]=useState(()=>localStorage.cs4||"0");
 return <div className={"studio-ui"+(dark?" dark":"")}><Work key={index} {...{albums,exit,index}} choose={i=>{localStorage.cs4=String(i);switchTo(i)}}/></div>
}
function Work({albums,exit,index,choose}:{albums:Album[];exit:()=>void;index:string;choose:(n:string)=>void}){
 const [site,set]=useState<Site>(),[history,versions]=useState<Record4[]>([]),[current,open]=useState(""),[preview,view]=useState<Site>(),[device,resize]=useState<Device>("desktop");
 const [message,note]=useState("加载中…"),[busy,wait]=useState(false),[error,fail]=useState(""),[panel,toggle]=useState("");
 const [sites,updateSites]=useState<{id:string,title:string}[]>([]);
 const [title,name]=useState(""),[seedIndex,seedFrom]=useState(5);

 const [loading,lock]=useState(false);
 const past=useRef<Site[]>([]),future=useRef<Site[]>([]),revision=useRef(0),queue=useRef(Promise.resolve()),pending=useRef(0),blocked=useRef(false);
 useEffect(()=>{
  let live=true;const seed=/^[0-5]$/.test(index)?example(Number(index)):{...example(5),id:index};
  catalog().then(updateSites).catch(()=>fail("无法列出其他网站"));
  load(seed.id).then(({draft,history})=>{
   if(!live)return;
   const s=validate(draft?.site??seed);revision.current=draft?.revision??0;versions(history);set(s);note(draft?"已恢复":"示例 · 修改后自动保存")
  }).catch(()=>fail("读取失败，保留原工作稿"));
  function guard(e:BeforeUnloadEvent){if(pending.current||blocked.current){e.preventDefault();e.returnValue=""}}
  window.addEventListener("beforeunload",guard);return()=>{live=false;window.removeEventListener("beforeunload",guard)}
 },[index]);
 if(!site)return <div>{error||message}<button onClick={exit}>返回</button></div>;
 const page=site.pages.find(p=>p.id===current)??site.pages.find(p=>p.id===site.home)??site.pages[0];
 async function create(seed:Site){
  lock(true);
  try{
   const next={...seed,id:uid()};
   await store(next,0);
   choose(next.id)
  }catch{fail("未创建网站，请检查内容和剩余空间")}finally{lock(false)}
 }
 function backup(){
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob([JSON.stringify(site)],{type:"application/json"}));
  a.download="FRAYO-"+site!.id+".frayo-site";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
 }
 function save(s:Site,release=false){
  if(blocked.current)return;
  if(release){try{publishable(s);fail("")}catch(e){fail(String(e));return}}
  pending.current++;wait(true);note("保存中…");
  queue.current=queue.current.then(async()=>{
   if(blocked.current)return;
   const record=await store(s,revision.current,release);revision.current=record.revision;
   if(release){versions(h=>[record,...h]);toggle("versions");view(record.site)}
   note("已保存 · "+record.revision);
  }).catch(e=>{blocked.current=true;fail(String(e));note("未保存")}).finally(()=>{if(!--pending.current)wait(false)})
 }
 function change(s:Site){past.current=[...past.current.slice(-59),site!];future.current=[];set(s);save(s)}
 function travel(back:boolean){
  const [a,b]=back?[past,future]:[future,past];const s=a.current.pop();if(s){b.current.push(site!);set(s);save(s)}
 }
 async function story(a:Album){
  wait(true);lock(true);
  try{const result=await importStory(site!,a);change(result.site);open(result.id);toggle("")}
  catch{wait(false);toggle("");fail("故事导入失败，请检查精选照片是否可用。已有的网站素材仍可预览。")}finally{lock(false)}
 }
 return <div className="cs4-shell" inert={loading}>
 <div className="cs4-top"><BrandMark/><button disabled={busy||blocked.current} onClick={exit}>返回</button>
 <select aria-label="切换网站" disabled={busy||blocked.current} value={index} onChange={e=>choose(e.target.value)}>{sites.map(s=><option key={s.id} value={s.id}>{s.id===site.id?site.title:s.title}</option>)}{names.map((n,i)=><option key={n} value={i}>{n}</option>)}</select>
 <button disabled={busy} onClick={()=>toggle(panel==="new"?"":"new")}>新建网站 / 备份</button>
 <input style={{width:143}} aria-label="网站名称" value={site.title} onChange={e=>change({...site,title:e.target.value})}/><strong role="status">{message}</strong>
 {preview?<><button onClick={()=>view(undefined)}>继续编辑</button>{(["desktop","tablet","mobile"] as const).map((v,i)=><button key={v} aria-pressed={device===v} onClick={()=>resize(v)}>{["桌面","平板","手机"][i]}</button>)}</>:<button onClick={()=>toggle(panel==="media"?"":"media")}>从图库或影集选图</button>}
 {!preview&&site.media.length>0&&<button onClick={()=>toggle("reuse")}>复用本站照片</button>}
 <PreviewButton site={referenced(preview??site)}/>
 <button onClick={()=>toggle(panel==="versions"?"":"versions")}>历史版本 · {history.length}</button>
 <button className="cs4-primary" disabled={busy||blocked.current} onClick={()=>toggle("confirm")}>保存本地版本</button></div>
 {error&&<div role="alert">{error}</div>}
 {panel==="new"&&<div className="cs4-pop"><input autoFocus aria-label="新网站名称" placeholder="新网站名称" maxLength={96} value={title} onChange={e=>name(e.target.value)}/>
 <select aria-label="起始内容" value={seedIndex} onChange={e=>seedFrom(+e.target.value)}>{names.map((n,i)=><option key={i} value={i}>{n}</option>)}</select>
 <button disabled={!title.trim()} onClick={()=>{const s=example(seedIndex);void create({...s,title:title.trim(),home:s.pages[0].id,pages:s.pages.map((p,i)=>seedIndex===5&&!i?{...p,title:"首页",slug:"home"}:p)})}}>创建网站</button>
 <button onClick={backup}>备份当前工作稿</button>
 <label>从备份新建<input type="file" accept=".frayo-site" onChange={async e=>{
 const f=e.target.files?.[0];if(!f)return;
 try{if(f.size>128*1024*1024)throw Error();await create(validate(JSON.parse(await f.text())))}catch{fail("备份不完整或过大，原稿未改变")}
 }}/></label><small>备份包含图片预览和草稿，不含发布历史。请妥善保管。</small></div>}
 {panel==="confirm"&&<div className="cs4-pop">将纳入发布范围的页面与文章保存为仅本机可见的独立版本。不会上传。如需提交审核，请返回影集并打开「发布」。<button onClick={()=>{toggle("");save(site,true)}}>确认保存</button><button onClick={()=>toggle("")}>取消</button></div>}
 {panel==="versions"&&<div className="cs4-pop">{!history.length&&"请先保存本地版本"}{!!history.length&&<p>导出的 HTML 可离线浏览，含该版本的所有页面和图片预览。文件没有访问权限保护，请谨慎分享。</p>}
 {history.map(v=><div key={v.revision}>版本 {v.revision} · {new Date(v.created).toLocaleString()} <button onClick={()=>{view(v.site);toggle("")}}>查看快照</button>
 <button disabled={busy} onClick={async()=>{
   wait(true);
   try{await exportEdition(v);note("已请求导出，请查看下载文件夹")}
   catch{fail("无法生成离线网页，请检查该版本的图片和页面。")}
   finally{wait(false)}
 }}>导出 HTML</button><button onClick={()=>{toggle("restore"+v.revision)}}>恢复到工作稿</button></div>)}</div>}
 {panel.startsWith("restore")&&<div className="cs4-pop">用所选快照替换工作稿（未发布文章不会保留，可撤销）<button onClick={()=>{change(history.find(v=>"restore"+v.revision===panel)!.site);view(undefined);toggle("")}}>确认恢复</button><button onClick={()=>toggle("")}>取消</button></div>}
 {panel==="reuse"&&<ReusePhotos site={site} page={page} close={()=>toggle("")} accept={next=>{
   change(next);toggle("");fail("");
   requestAnimationFrame(()=>document.querySelector(".ce-paper [data-block]:last-of-type")?.scrollIntoView({block:"nearest"}));
 }}/>}
 {panel==="media"&&<PhotoPicker albums={albums} site={site} page={page} story={story} close={()=>toggle("")} accept={next=>{change(next);toggle("");fail("")}}/>}
 {preview?<div className="cs4-scroll"><div className="cs4-view" style={{width:device==="mobile"?390:device==="tablet"?800:"100%"}}><Reader key={history.find(v=>v.site===preview)?.revision??"draft"} site={preview} device={device} initial={page.id}/></div></div>:
 <Editor site={site} page={page} change={change} open={open} undo={()=>travel(true)} redo={()=>travel(false)} canUndo={!!past.current.length} canRedo={!!future.current.length} preview={()=>{view(site);toggle("")}}/>}
 </div>
}
