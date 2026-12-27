import {publishable,type Record4} from "./store";
import template from "../../preview-dist/offline.html?raw";

export async function exportEdition(record:Record4,current=false){
 const site=publishable(record.site);
 for(const m of site.media){
   if(!m.src.startsWith("/creative/"))continue;
   const response=await fetch(m.src);
   if(!response.ok)throw Error("示例照片不可用");
   const blob=await response.blob();
   m.src=await new Promise<string>((resolve,reject)=>{
     const reader=new FileReader();
     reader.onload=()=>resolve(String(reader.result));
     reader.onerror=()=>reject(reader.error);
     reader.readAsDataURL(blob);
   });
 }
 const json=JSON.stringify(site).replaceAll("<","\\u003c");
 const html=template.replace("__FRAYO_SITE__",()=>json);
 const link=document.createElement("a");
 link.href=URL.createObjectURL(new Blob([html],{type:"text/html;charset=utf-8"}));
 link.download=current?"FRAYO-draft.html":"FRAYO-v"+record.revision+".html";
 link.click();
 setTimeout(()=>URL.revokeObjectURL(link.href),60000);
}
