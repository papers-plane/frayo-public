import {invoke} from "@tauri-apps/api/core";
import {loadPhotoPage,type PhotoCursor} from "../photoPages";
import {catalogId,type Album,type Photo} from "../studio/model";
import {visibleStory} from "../studio/story";
import {uid,type Block,type Media,type Site,type Page} from "./types";

export async function rendition(library:string,m:Photo):Promise<Media>{
 if(!/^[0-9a-f]{64}$/i.test(m.sha))throw Error("照片内容标识尚未就绪");
 const bytes=await invoke<ArrayBuffer>("thumbnail_preview",{library,root:m.rootId,relative:m.path,size:1280,expectedSha256:m.sha});
 const src=await new Promise<string>((resolve,reject)=>{
  const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=reject;
  reader.readAsDataURL(new Blob([bytes],{type:new Uint8Array(bytes)[0]===137?"image/png":"image/jpeg"}));
 });
 return {id:"photo-"+m.sha,src,alt:"图库作品",width:m.width||1,height:m.height||1}
}

export async function importStory(site:Site,album:Album){
 const library=catalogId(album);
 const wanted=new Set(album.order),photos=new Map<string,Photo>();
 let cursor:PhotoCursor|null=null;
 do{
  const batch=await loadPhotoPage(library,cursor);
  if(batch.reset)throw Error("图库发生变化，请重试");
  for(const p of batch.photos as Photo[])if(wanted.has(p.sha))photos.set(p.sha,p);
  cursor=batch.nextCursor
 }while(cursor&&photos.size<wanted.size);
 const chapters=visibleStory(album,photos);
 if(!chapters.length)throw Error("请先在影集中精选照片");
 const media:Media[]=[],blocks:Block[]=[];
 for(const ch of chapters){
  blocks.push({kind:"chapter",id:uid(),version:1,text:ch.title});
  if(ch.text)blocks.push({kind:"text",id:uid(),version:1,text:ch.text});
  for(const key of ch.keys){
   const p=photos.get(key);
   if(!p)throw Error("缺少章节照片，请恢复来源后重试");
   const item=site.media.find(m=>m.id==="photo-"+p.sha)??await rendition(library,p);media.push(item);
   blocks.push({id:uid(),version:1,kind:"photos",layout:"Full Width",shots:[{id:item.id,caption:album.edits[key]?.caption}]})
  }
 }
 const id=uid();
 const page:Page={id,mode:"Story",title:album.title,description:album.description,slug:"story-"+id,template:"Photo Journal",blocks,cover:media[0]?.id};
 return {site:{...site,pages:[...site.pages,page],media:[...new Map([...site.media,...media].map(m=>[m.id,m])).values()]},id}
}
