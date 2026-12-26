import type {Media} from "./types";
// Decode only user-selected files. Re-encode a bounded derivative without source metadata.
export async function localPhotos(files:File[],existing:Media[]){
 const items=new Map(existing.map(m=>[m.id,m]));
 if(files.length>30)throw Error("每次最多选择 30 张照片");
 for(const f of files){
  if(!["image/jpeg","image/png","image/webp"].includes(f.type)||f.size>32*1024*1024)throw Error("请选择 32 MB 以内的 JPEG、PNG 或 WebP");
  const id="photo-"+Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await f.arrayBuffer())),x=>x.toString(16).padStart(2,"0")).join("");
  if(items.has(id))continue;
  const image=await createImageBitmap(f);
  try{
   const {width,height}=image;
   const scale=Math.min(1,1280/Math.max(width,height));
   const c=document.createElement("canvas");
   c.width=Math.max(1,Math.round(width*scale));c.height=Math.max(1,Math.round(height*scale));
   const ctx=c.getContext("2d")!;
   ctx.drawImage(image,0,0,c.width,c.height);
   const src=c.toDataURL(f.type==="image/png"?"image/png":"image/jpeg",.91);
   if(src.length>12*1024*1024)throw Error("照片预览过大，请选择较小的图片");
   items.set(id,{id,src,width,height,alt:"摄影作品 "+(items.size+1)})
  }finally{image.close()}
 }
 return [...items.values()]
}


// Keep previously saved drafts and historical versions unchanged.
export async function previewCopy<T extends {media:Media[]}>(site:T){
 const media:Media[]=[];
 for(const m of site.media){
  if(!m.src.startsWith("data:") || Math.max(m.width,m.height)<=1280){media.push(m);continue}
  const img=new Image();
  img.src=m.src;
  await img.decode();
  const k=1280/Math.max(img.naturalWidth,img.naturalHeight);
  if(k>=1){media.push(m);continue}
  const c=document.createElement("canvas");
  c.width=Math.max(1,Math.round(k*img.naturalWidth));
  c.height=Math.max(1,Math.round(k*img.naturalHeight));
  c.getContext("2d")!.drawImage(img,0,0,c.width,c.height);
  media.push({...m,src:c.toDataURL(m.src.startsWith("data:image/png")?"image/png":"image/jpeg",.91)})
 }
 return {...site,media}
}
