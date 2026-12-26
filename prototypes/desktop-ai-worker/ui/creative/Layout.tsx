import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { justifiedRows, columnCount } from "../studio/rows";
import type { Block, Device, Layout, Media, Shot, Style } from "./types";
import "./layout.css";

const sans = 'Inter, "Segoe UI", "Microsoft YaHei", sans-serif';
const serif = 'Georgia, "Songti SC", SimSun, serif';
type Theme = {background:string;color:string;font:string;layout:Layout;gap:number;width:number};
function preset(background:string,color:string,font:string,layout:Layout,gap:number,width:number):Theme {
  return {background,color,font,layout,gap,width};
}
export const templates:Record<string, Theme> = {
  "Minimal Portfolio": preset("#ffffff","#262523",sans,"Justified",12,1220),
  "Editorial Magazine": preset("#f6f2e9","#351d1a",serif,"Magazine",26,1320),
  "Darkroom": preset("#121315","#ececeb",sans,"Slideshow",8,1500),
  "Modern Portfolio": preset("#f2f4f5","#162833",sans,"Masonry",16,1410),
  "Photo Journal": preset("#faf7ef","#3c4131",serif,"Editorial",30,880),
  "Model Showcase": preset("#1e272b","#f5eeda",sans,"Mosaic",6,1180),
  "Minimal Blog": preset("#ffffff","#232624",sans,"Full Width",24,740),
  "Editorial Blog": preset("#fcf8f0","#432723",serif,"Split",22,1000),
  "Photo Journal Blog": preset("#f5f5ed","#343e36",serif,"Mixed",18,940),
  "Technical Tutorial": preset("#f5f8fc","#1c3145",sans,"Aspect Grid",12,960)
};
type Focus = (index:number,x:number,y:number)=>void;
type Entry = {index:number;shot:Shot;image?:Media;s:Style;aspect:number};
function responsive(item:Block|Shot,device:Device) {
  return {...item.style,...(device==="desktop"?{}:item[device])};
}
function aspectRatio(value:string|undefined,fallback:number) {
  const [x,y=1]=value?.split(/[:/]/).map(Number)??[];
  return x/y>0 && Number.isFinite(x/y)?x/y:fallback;
}
function Frame({entry,open,onFocus,frame}:{
  entry:Entry;open:()=>void;onFocus?:Focus;frame:CSSProperties;
}) {
  const {index,image,s}=entry;
  const start=useRef<number[]|null>(null);
  const [point,setPoint]=useState<number[]>();
  const [x,y]=point??[s.x??50,s.y??50];
  function drag(e:PointerEvent<HTMLButtonElement>,finish=false) {
    if (!start.current) return;
    if (Math.hypot(e.clientX-start.current[0],e.clientY-start.current[1])>4) {
      const rect=e.currentTarget.getBoundingClientRect();
      const pct=(n:number)=>Math.round(Math.max(0,Math.min(n*100,100)));
      const u=pct((e.clientX-rect.left)/rect.width),v=pct((e.clientY-rect.top)/rect.height);
      if(finish) onFocus?.(index,u,v);
      else setPoint([u,v]);
    }
  }
  function reset(){start.current=null;setPoint(undefined)}
  return <button type="button" data-shot={index} className="fr-frame"
    aria-label={(onFocus?"选择图片 ":"放大图片 ")+(image?.alt||index+1)}
    style={{...frame,borderRadius:s.radius,touchAction:onFocus?"none":undefined,cursor:onFocus?"crosshair":"zoom-in"}}
    onClick={onFocus?undefined:e=>{e.stopPropagation();open()}}
    onPointerDown={e=>{
      if(!onFocus||e.button!==0) return;
      start.current=[e.clientX,e.clientY];e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e=>drag(e)} onPointerCancel={reset} onLostPointerCapture={reset}
    onPointerUp={e=>{drag(e,true);reset()}}>
    {image?<img src={image.src.replace(/^\/creative\//,"./creative/")} alt={image.alt} loading="lazy" decoding="async" draggable={false}
      style={{objectFit:s.fit??"cover",objectPosition:x+"% "+y+"%"}}/>:"媒体不可用"}
    {point&&<span className="fr-target" style={{left:x+"%",top:y+"%"}}/>}
  </button>;
}

function Viewer({items,initial,close}:{items:Entry[];initial:number;close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const swipe=useRef(0);
  const [cursor,setCursor]=useState(initial);
  const [play,setPlay]=useState(false);
  const [zoom,setZoom]=useState(false);
  const count=items.length;
  const {image,shot}=items[cursor%count];
  function move(delta:number){setZoom(false);setCursor(n=>(n+delta+count)%count)}
  useEffect(()=>{
    const d=dialog.current!;
    d.showModal();
    return ()=>d.close();
  },[]);
  useEffect(()=>{
    if(!play) return;
    const timer=setInterval(()=>setCursor(n=>(n+1)%count),4200);
    return ()=>clearInterval(timer);
  },[play,count]);
  return createPortal(<dialog ref={dialog} className="fr-view" aria-label="照片浏览" onCancel={close}
    onClick={e=>e.stopPropagation()} onKeyDown={e=>{
      e.stopPropagation();
      if(e.key==="ArrowLeft") move(-1);
      if(e.key==="ArrowRight") move(1);
    }}>
    <div className="fr-top">
      <span>{cursor%count+1} / {count}</span>
      {count>1&&<button type="button" onClick={()=>{setZoom(false);setPlay(!play)}}>{play?"暂停":"播放"}</button>}
      <button type="button" onClick={()=>{setPlay(false);setZoom(!zoom)}}>{zoom?"适应窗口":"原尺寸"}</button>
      <button type="button" onClick={close}>关闭</button>
    </div>
    <div className="fr-stage" onTouchStart={e=>{swipe.current=e.touches[0].clientX}}
      onTouchEnd={e=>{const dx=e.changedTouches[0].clientX-swipe.current;if(!zoom&&Math.abs(dx)>52) move(dx>0?-1:1)}}>
      {image?<img key={cursor} className={zoom?"fr-zoom":""} alt={image.alt} src={image.src.replace(/^\/creative\//,"./creative/")}/>:"媒体不可用"}
    </div>
    <div className="fr-controls">
      {count>1&&<button type="button" onClick={()=>move(-1)}>上一张</button>}
      <span>{shot.caption||image?.alt}</span>
      {count>1&&<button type="button" onClick={()=>move(1)}>下一张</button>}
    </div>
  </dialog>,document.body);
}

export function PhotoLayout({block,media,device,onFocus}:{
  block:Block;media:Media[];device:Device;onFocus?:Focus;
}) {
  const host=useRef<HTMLDivElement>(null);
  const rail=useRef<HTMLDivElement>(null);
  const [width,setWidth]=useState(960);
  const [view,show]=useState<number>();
  const [split,setSplit]=useState(50);
  const base=responsive(block,device);
  const sources=new Map(media.map(m=>[m.id,m]));
  const layout=block.layout??"Grid";
  const items:Entry[]=(block.shots??[]).flatMap((shot,index)=>{
    const s=responsive(shot,device);
    if(s.hidden) return [];
    const image=sources.get(shot.id);
    const natural=image&&image.height>0&&image.width>0?image.width/image.height:1;
    const ratio=s.ratio??base.ratio;
    const aspect=aspectRatio(ratio,ratio==null&&layout==="Aspect Grid"?1:natural);
    return [{shot,index,image,s:{...base,width:undefined,...s},aspect}];
  });
  useEffect(()=>{
    if(!host.current) return;
    const observer=new ResizeObserver(([entry])=>setWidth(entry.contentRect.width));
    observer.observe(host.current);
    return ()=>observer.disconnect();
  },[base.hidden,items.length]);
  if(base.hidden) return null;
  if(!items.length) return onFocus?<p>添加照片后预览布局</p>:null;
  const mobile=device==="mobile";
  const gap=base.gap??12;
  const cols=columnCount(width,Math.max(1,base.columns??(mobile?2:3)));
  function tile(n:number,style:CSSProperties={},fixed?:number){
    const entry=items[n];
    const {s,shot,index,aspect}=entry;
    return <figure key={index} data-shot={index} style={{...style,width:s.width!=null?s.width+"%":undefined,
      marginInlineStart:layout==="Justified"?0:s.align==="left"?0:"auto",marginInlineEnd:layout==="Justified"?0:s.align==="right"?0:"auto",textAlign:s.align}}>
      <Frame entry={entry} onFocus={onFocus} open={()=>show(n)}
        frame={{aspectRatio:aspect,height:fixed??s.height}}/>
      {shot.caption&&<figcaption>{shot.caption}</figcaption>}
    </figure>;
  }
  function body(){
    if(block.kind==="compare"){
      if(items.length<2) return tile(0);
      const frame={aspectRatio:items[0].aspect,height:items[0].s.height};
      return <div className="fr-compare">
        <Frame entry={items[1]} onFocus={onFocus} frame={frame} open={()=>show(1)}/>
        <Frame entry={items[0]} onFocus={onFocus} frame={{...frame,position:"absolute",inset:0,clipPath:"inset(0 "+(100-split)+"% 0 0)"}} open={()=>show(0)}/>
        <i style={{left:split+"%"}}/>
        <input type="range" min={0} max={100} value={split} aria-label="调整前后对比" onChange={e=>setSplit(+e.target.value)}/>
      </div>
    }
    if(layout==="Justified") return justifiedRows(items.map(i=>i.aspect),width,mobile?145:245,gap).map(row=>
      <div key={row.start} style={{display:"flex",gap}}>
        {items.slice(row.start,row.end).map((item,j)=>tile(row.start+j,{flex:"0 1 "+row.height*item.aspect+"px",margin:0},row.height))}
      </div>);
    if(layout==="Masonry") return <div style={{columns:cols,columnGap:gap}}>
      {items.map((_,i)=>tile(i,{breakInside:"avoid",marginBottom:gap}))}
    </div>;
    if(layout==="Carousel"||layout==="Slideshow"){
      const slide=layout==="Slideshow";
      function current(){
        const el=rail.current;
        if(!el) return 0;
        const left=el.getBoundingClientRect().left;
        const offsets=Array.from(el.children,node=>Math.abs(node.getBoundingClientRect().left-left));
        return offsets.indexOf(Math.min(...offsets));
      }
      function scroll(dir:number){
        const el=rail.current;
        if(!el) return;
        const last=el.scrollLeft+el.clientWidth>=el.scrollWidth-1;
        const i=current()+dir;
        const target=el.children[i];
        if(target&&!(dir>0&&last)) el.scrollBy({left:target.getBoundingClientRect().left-el.getBoundingClientRect().left,behavior:"smooth"});
        else el.scrollTo({left:i<0?el.scrollWidth:0,behavior:"smooth"});
      }
      return <>
        <div className="fr-rail" style={{gap}} ref={rail}>
          {items.map((e,i)=>tile(i,{flex:"0 0 "+(slide?"100%":mobile?"83%":Math.min(78,e.aspect*42)+"%")},e.s.height??Math.round(width*(slide ? .62 : .44))))}
        </div>
        <div className="fr-controls">
          <button type="button" onClick={()=>scroll(-1)}>上一张</button>
          <button type="button" onClick={()=>show(current())}>全屏浏览</button>
          <button type="button" onClick={()=>scroll(1)}>下一张</button>
        </div>
      </>
    }
    const count=layout==="Split"?(mobile?1:2):["Full Width","Editorial"].includes(layout)?1:cols;
    return <div style={{display:"grid",gap,gridTemplateColumns:"repeat("+count+",minmax(0,1fr))",alignItems:"center"}}>
      {items.map((item,i)=>{
        const span=layout==="Magazine"&&i%5===0?Math.max(1,count-1):
          layout==="Mosaic"&&[0,3].includes(i%6)?Math.min(2,count):
          layout==="Mixed"&&i%(count+1)===0?count:1;
        const height=layout==="Mosaic"&&!item.s.ratio&&!item.s.height?Math.round(width/count*.88):undefined;
        return tile(i,{gridColumn:"span "+span},height)
      })}
    </div>
  }
  return <div ref={host} className="fr-photos" data-layout={layout} style={{gap}}>
    {body()}
    {view!=null&&<Viewer items={items} initial={view} close={()=>show(undefined)}/>}
  </div>;
}
