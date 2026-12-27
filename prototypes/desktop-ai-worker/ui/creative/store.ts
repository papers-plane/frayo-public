import type {Site} from "./types";
export type Record4={site:Site;revision:number;created:string;renderer:"creative-1"};
export function validate(site:Site){
 const ids=new Set<string>();
 function unique(id:string){if(!id||ids.has(id))throw Error("重复或无效的内容标识");ids.add(id)}
 if(typeof site.title!=="string"||!site.id||!Array.isArray(site.media)||!Array.isArray(site.pages))throw Error("无效的网站");
 if(site.version!==1||!site.pages.length)throw Error("无法读取此版本");
 for(const m of site.media){
  unique(m.id);
  if(!/^\/creative\/[pm]\d+\.jpg$/.test(m.src)&&!/^data:image\/(jpeg|png);base64,[a-z0-9+/]+=*$/i.test(m.src))throw Error("仅支持已授权本地图片");
 }
 for(const p of site.pages){
  unique(p.id);
  if(typeof p.title!=="string"||typeof p.slug!=="string"||!Array.isArray(p.blocks))throw Error("页面不完整");
  for(const b of p.blocks){
   unique(b.id);
   if(b.version!==1||!["heading","text","photos","compare","quote","divider","space","chapter","parameters","video","related","toc"].includes(b.kind))throw Error("不支持此内容区块");
   if(b.shots?.some(s=>!site.media.some(m=>m.id===s.id)))throw Error("引用的图片不可用");
  }
 }
 return site
}
export function publishable(site:Site){
 const pages=site.pages.filter(p=>!p.draft&&(p.mode!=="Blog"||p.published));
 if(site.home&&!pages.some(p=>p.id===site.home))throw Error("请将首页纳入发布版本");
 if(!pages.length||pages.some(p=>!p.title.trim()||!/^[-_\p{L}\d]+$/u.test(p.slug)||pages.some(q=>q!==p&&q.slug===p.slug)))throw Error("请检查发布范围、标题和唯一网址");
 return structuredClone(validate(referenced({...site,pages})))
}
export function referenced(site:Site){
 const {pages}=site;
 const media=site.media.filter(m=>m.id===site.cover||m.id===site.logo||pages.some(p=>p.cover===m.id||p.blocks.some(b=>b.shots?.some(s=>s.id===m.id))));
 const result={...site,media};
 delete (result as Site & {albumSelection?:string[]}).albumSelection;
 return result
}
let pending:Promise<IDBDatabase>|undefined;
function database(){
 return pending??=new Promise<IDBDatabase>((resolve,reject)=>{
  const q=indexedDB.open("FRAYO-Creative-1",1);
  q.onupgradeneeded=()=>{q.result.createObjectStore("drafts");q.result.createObjectStore("editions")};
  q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)
 })
}
export async function load(id:string){
 const db=await database();
 return new Promise<{draft?:Record4;history:Record4[]}>((resolve,reject)=>{
  const t=db.transaction(["drafts","editions"]);
  const d=t.objectStore("drafts").get(id),h=t.objectStore("editions").getAll(IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]));
  t.oncomplete=()=>resolve({draft:d.result,history:h.result.reverse()});t.onabort=()=>reject(t.error)
 })
}
export async function store(site:Site,expected:number,release=false){
 validate(site);
 const db=await database();
 return new Promise<Record4>((resolve,reject)=>{
  const t=db.transaction(["drafts","editions"],"readwrite",{durability:"strict"});
  const drafts=t.objectStore("drafts"),q=drafts.get(site.id);
  const next:Record4={renderer:"creative-1",revision:expected+1,site,created:new Date().toISOString()};
  const item=release?{...next,site:publishable(site)}:next;
  q.onsuccess=()=>{
   if((q.result?.revision??0)!==expected){t.abort();return}
   drafts.put(next,site.id);
   if(release)t.objectStore("editions").add(item,[site.id,next.revision])
  };
  t.oncomplete=()=>resolve(item);t.onabort=()=>reject(Error("保存失败，可能存在版本冲突或磁盘空间不足。请保留当前窗口。"))
 })
}
export async function catalog(){
 const db=await database();
 return new Promise<{id:string,title:string}[]>((resolve,reject)=>{
  const t=db.transaction("drafts");
  const q=t.objectStore("drafts").openCursor();
  const sites:{id:string,title:string}[]=[];
  q.onsuccess=()=>{
   const c=q.result;
   if(!c)return;
   if(!/^show[0-5]$/.test(String(c.key)))sites.push({id:String(c.key),title:c.value.site.title});
   c.continue()
  };
  t.oncomplete=()=>resolve(sites);t.onabort=()=>reject(t.error)
 })
}
