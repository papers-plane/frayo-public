import {AlbumChanges} from "./AlbumBridge";
import {albumSiteId,copyAlbumPage} from "./albumLink";
import {DeliveryDialog} from "./DeliveryDialog";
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

export function Creative({albums,exit,dark,initial,backLabel,publish}:{publish?:(a:Album)=>void;initial:string;backLabel:string;albums:Album[];exit:()=>void;dark:boolean}){
 const [index,switchTo]=useState(initial);
 return <div className={"studio-ui"+(dark?" dark":"")}><Work key={index} {...{albums,exit,index,backLabel,publish}} choose={i=>{localStorage.cs4=String(i);switchTo(i)}}/></div>
}
function Work({albums,exit,index,choose,backLabel,publish}:{publish?: (a:Album)=>void;backLabel:string;albums:Album[];exit:()=>void;index:string;choose:(n:string)=>void}){
 const [site,set]=useState<Site>(),[history,versions]=useState<Record4[]>([]),[current,open]=useState(""),[preview,view]=useState<Site>(),[device,resize]=useState<Device>("desktop");
 const [message,note]=useState("加载中…"),[busy,wait]=useState(false),[error,fail]=useState(""),[panel,toggle]=useState("");
 const [sites,updateSites]=useState<{id:string,title:string}[]>([]);
 const [newTitle,rename]=useState("");
 const [destination,dest]=useState("");
 const [title,name]=useState(""),[seedIndex,seedFrom]=useState(5);

 const [loading,lock]=useState(false);
 const past=useRef<Site[]>([]),future=useRef<Site[]>([]),revision=useRef(0),queue=useRef(Promise.resolve()),pending=useRef(0),blocked=useRef(false);
 useEffect(()=>{
  let live=true;const seed=/^[0-5]$/.test(index)?example(Number(index)):{...example(5),id:index};
  catalog().then(updateSites).catch(()=>fail("无法列出其他网站"));
  load(seed.id).then(({draft,history})=>{
   if(!live)return;
   if(!draft&&!/^[0-5]$/.test(index))throw Error("未找到作品");
   const s=validate(draft?.site??seed);
   const last=localStorage.getItem("page."+index);
   open(s.pages.find(p=>p.id===last)?.id??s.home??s.pages[0].id);revision.current=draft?.revision??0;versions(history);set(s);note(draft?"已恢复":"示例 · 修改后自动保存")
  }).catch(()=>fail("读取失败，保留原工作稿"));
  function guard(e:BeforeUnloadEvent){if(pending.current||blocked.current){e.preventDefault();e.returnValue=""}}
  window.addEventListener("beforeunload",guard);return()=>{live=false;window.removeEventListener("beforeunload",guard)}
 },[index]);
 if(!site)return <div>{error||message}<button onClick={exit}>返回</button></div>;
 const album=albums.find(a=>albumSiteId(a)===index);
 const page=site.pages.find(p=>p.id===current)??site.pages.find(p=>p.id===site.home)??site.pages[0];
 async function addPage(){
  if(!site||!destination||loading)return;
  lock(true);
  try{
   const fresh=destination==="new";
   const blank=example(5);
   const target=fresh?{revision:0,site:{...blank,id:uid(),title:newTitle.trim(),home:blank.pages[0].id,pages:[{...blank.pages[0],title:"首页",slug:"home"}]}}:(await load(destination)).draft;
   if(!target)throw Error("未找到网站");
   const next=copyAlbumPage(site,page,target.site);
   await store(next,target.revision);
   localStorage.setItem("page."+next.id,next.pages.at(-1)!.id);
   updateSites(await catalog());dest("");rename("");toggle("");note("已作为独立草稿加入「"+next.title+"」");
  }catch(e){fail(e instanceof Error?e.message:"无法加入，原稿未改变")}
  finally{lock(false)}
 }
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
  a.href=URL.createObjectURL(new Blob([JSON.stringify({...site,albumSelection:undefined})],{type:"application/json"}));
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
   note((release?"已保存历史版本 ":"工作稿已自动保存 · ")+record.revision);
  }).catch(e=>{blocked.current=true;fail(String(e));note("未保存")}).finally(()=>{if(!--pending.current)wait(false)})
 }
 async function deliver(s:Site){
  if(panel==="confirm"){
   publishable(s);
   if(s.pages.some((p,i)=>p!==site!.pages[i])){past.current=[...past.current.slice(-59),site!];future.current=[];set(s)}
   save(s,true);
   await queue.current;
   if(blocked.current)throw Error("未能保存，请检查存储空间或工作稿冲突。");
  }else{
   const v=history.find(v=>panel==="export"+v.revision);
   await exportEdition(v??{site:s,revision:revision.current,created:"",renderer:"creative-1"},!v);
   note("已请求导出，请查看下载文件夹");
  }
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
 <div className="cs4-top"><BrandMark/><button disabled={busy||blocked.current} onClick={exit}>{backLabel}</button>
 <select aria-label="切换网站" disabled={busy||blocked.current} value={index} onChange={e=>choose(e.target.value)}>{sites.map(s=><option key={s.id} value={s.id}>{s.id===site.id?site.title:s.title}</option>)}{names.map((n,i)=><option key={n} value={i}>示例 · {n}</option>)}</select>
 <button disabled={busy} onClick={()=>toggle(panel==="new"?"":"new")}>新建网站 / 备份</button>
 {album&&!preview&&<AlbumChanges album={album} site={site} change={change}/>}
 <input style={{width:143}} aria-label="网站名称" value={site.title} onChange={e=>change({...site,title:e.target.value})}/><strong role="status">{message}</strong>
 {preview?<><button onClick={()=>view(undefined)}>继续编辑</button>{(["desktop","tablet","mobile"] as const).map((v,i)=><button key={v} aria-pressed={device===v} onClick={()=>resize(v)}>{["桌面","平板","手机"][i]}</button>)}</>:<button onClick={()=>toggle(panel==="media"?"":"media")}>从图库或影集选图</button>}
 {!preview&&site.media.length>0&&<button onClick={()=>toggle("reuse")}>复用本站照片</button>}
 {!preview&&<button disabled={busy} onClick={()=>toggle(panel==="copy"?"":"copy")}>添加至网站</button>}
 <PreviewButton site={referenced(preview??site)} pageId={page.id}/>
 <button disabled={busy||blocked.current} onClick={()=>toggle("export"+(history.find(v=>v.site===preview)?.revision??""))}>导出 HTML</button>
 {publish&&<button disabled={busy} onClick={()=>toggle(panel==="submit"?"":"submit")}>发布</button>}
 <button onClick={()=>toggle(panel==="versions"?"":"versions")}>历史版本 · {history.length}</button>
 {!history.some(v=>v.site===preview)&&<button className="cs4-primary" disabled={busy||blocked.current} onClick={()=>toggle("confirm")}>保存历史版本</button>}</div>
 {error&&<div role="alert">{error}</div>}
 {panel==="submit"&&publish&&<div className="cs4-pop">
  <strong>{site.title}</strong>　{history.length?"请在影集发布页选择已保存版本，核对受众和目标后再提交审核。":"请先保存历史版本。服务器提交需要对应影集的原片。"}
  {history.length>0&&(album?[album]:albums).map(a=><button key={a.id} onClick={()=>publish(a)}>前往发布 · {a.title}</button>)}
  <button onClick={()=>toggle("")}>关闭</button>
 </div>}
 {panel==="copy"&&<div className="cs4-pop">
   将「{page.title}」复制为独立草稿。后续修改互不影响，需在网站中确认纳入版本。
   <select aria-label="目标网站" value={destination} onChange={e=>dest(e.target.value)}>
    <option value="">选择已有网站</option><option value="new">新建网站…</option>{sites.filter(s=>s.id!==site.id&&!s.id.startsWith("album-")).map(s=><option key={s.id} value={s.id}>{s.title}</option>)}
   </select>
   {destination==="new"&&<input aria-label="目标网站名称" value={newTitle} maxLength={96} placeholder="新网站名称" onChange={e=>rename(e.target.value)}/>}
   <button disabled={!destination||busy||loading||(destination==="new"&&!newTitle.trim())} onClick={addPage}>确认添加</button>
<button onClick={()=>toggle("")}>取消</button>
 </div>}
 {panel==="new"&&<div className="cs4-pop"><input autoFocus aria-label="新网站名称" placeholder="新网站名称" maxLength={96} value={title} onChange={e=>name(e.target.value)}/>
 <select aria-label="起始内容" value={seedIndex} onChange={e=>seedFrom(+e.target.value)}>{names.map((n,i)=><option key={i} value={i}>{n}</option>)}</select>
 <button disabled={!title.trim()} onClick={()=>{const s=example(seedIndex);void create({...s,title:title.trim(),home:s.pages[0].id,pages:s.pages.map((p,i)=>seedIndex===5&&!i?{...p,title:"首页",slug:"home"}:p)})}}>创建网站</button>
 <button onClick={backup}>导出可编辑的项目备份</button>
 <label>从备份新建<input type="file" accept=".frayo-site" onChange={async e=>{
 const f=e.target.files?.[0];if(!f)return;
 try{if(f.size>128*1024*1024)throw Error();await create(validate(JSON.parse(await f.text())))}catch{fail("备份不完整或过大，原稿未改变")}
 }}/></label><small>备份包含图片预览和草稿，不含发布历史。请妥善保管。</small></div>}
 {(panel==="confirm"||panel.startsWith("export"))&&<DeliveryDialog key={panel} site={site}
    snapshot={history.find(v=>panel==="export"+v.revision)} save={panel==="confirm"}
    close={()=>toggle(old=>old===panel?(panel.startsWith("export")&&panel!=="export"?"versions":""):old)} edit={()=>{view(undefined);toggle("export")}} confirm={deliver}/>}
 {panel==="versions"&&<div className="cs4-pop">{!history.length&&"请先保存历史版本"}{!!history.length&&<p>导出的 HTML 可离线浏览，含该版本的所有页面和图片预览。文件没有访问权限保护，请谨慎分享。</p>}
 {history.map(v=><div key={v.revision}>版本 {v.revision} · {new Date(v.created).toLocaleString()} <button onClick={()=>{view(v.site);toggle("")}}>查看快照</button>
 <button disabled={busy} onClick={()=>toggle("export"+v.revision)}>导出此版本 HTML</button><button onClick={()=>{toggle("restore"+v.revision)}}>恢复到工作稿</button></div>)}</div>}
 {panel.startsWith("restore")&&<div className="cs4-pop">用所选快照替换工作稿（未发布文章不会保留，可撤销）<button onClick={()=>{change(Object.assign({},history.find(v=>"restore"+v.revision===panel)!.site,{albumSelection:(site as Site & {albumSelection?:string[]}).albumSelection}));view(undefined);toggle("")}}>确认恢复</button><button onClick={()=>toggle("")}>取消</button></div>}
 {panel==="reuse"&&<ReusePhotos site={site} page={page} close={()=>toggle("")} accept={next=>{
   change(next);toggle("");fail("");
   requestAnimationFrame(()=>document.querySelector(".ce-paper [data-block]:last-of-type")?.scrollIntoView({block:"nearest"}));
 }}/>}
 {panel==="media"&&<PhotoPicker albums={albums} site={site} page={page} story={story} close={()=>toggle("")} accept={next=>{change(next);toggle("");fail("")}}/>}
 {preview?<div className="cs4-scroll"><div className="cs4-view" style={{width:device==="mobile"?390:device==="tablet"?800:"100%"}}><Reader key={history.find(v=>v.site===preview)?.revision??"draft"} site={preview} device={device} initial={page.id}/></div></div>:
 <Editor site={site} page={page} change={change} open={id=>{localStorage.setItem("page."+index,id);open(id)}} undo={()=>travel(true)} redo={()=>travel(false)} canUndo={!!past.current.length} canRedo={!!future.current.length} preview={()=>{view(site);toggle("")}}/>}
 </div>
}
