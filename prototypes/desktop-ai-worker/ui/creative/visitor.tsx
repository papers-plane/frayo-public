import {createRoot} from "react-dom/client";
import {useState,useEffect} from "react";
import {Reader} from "./Renderer";
import type {Site} from "./types";
import "../styles.css";
import "../studio/studio.css";

const root=createRoot(document.getElementById("root")!);
const remote=location.pathname.endsWith("/index.html") && location.pathname.startsWith("/api/v1/visitor/");
function Website({site}:{site:Site}){
 const [width,set]=useState(innerWidth);
 useEffect(()=>{const reflow=()=>set(innerWidth);window.addEventListener("resize",reflow);return()=>window.removeEventListener("resize",reflow)},[]);
 return <div className="studio-ui" style={{display:"block",height:"auto",overflow:"visible"}}>
 <Reader site={site} initial={(!remote&&(site as Site & {previewPage?:string}).previewPage)||site.home||site.pages[0].id} device={width<600?"mobile":width<1000?"tablet":"desktop"}/></div>
}
async function read(name:string){
 const r=await fetch("./"+name,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error();return r
}
let last="";
async function refresh(){
 try{
 const v=remote?"server":await (await read("revision")).text();
 if(v!==last){
 const site:Site=await (await read("site.json")).json();
 if(site.version!==1||!site.pages.length)throw Error();
 for(const m of site.media){
 if(remote){if(!m.src.startsWith("/api/v1/visitor/")||m.src.includes(".."))throw Error()}
 else m.src=m.src.replace(/^\.\/creative\//,"/creative/");
 }
 if(!remote&&last&&location.hash)history.replaceState(null,"",location.pathname);
 root.render(<Website key={v} site={site}/>);last=v
 }
 if(!remote)setTimeout(refresh,1500)
 }catch{root.render(<main style={{padding:40}}>{remote?"页面不可用，请检查访问权限。":"预览已停止，请返回 FRAYO 重新打开网站。"}</main>)}
}
void refresh();
