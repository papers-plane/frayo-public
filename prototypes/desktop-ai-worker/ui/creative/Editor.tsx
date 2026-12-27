import { useEffect, useRef, useState, type DragEvent } from "react";
import { layouts, uid, type Block, type Device, type EditorProps, type Layout, type Page, type Shot, type Style } from "./types";
import { PageCanvas } from "./Renderer";
import { PageManager } from "./Blog";
import { templates } from "./Layout";
import {templateName,tryTemplate,type Preset} from "./templateTrial";
import "./editor.css";

type Kind = Block["kind"];
type Drag = {block:string}|{media:string}|{kind:Kind};
const names:Record<Kind,string>={heading:"标题",text:"正文",photos:"图片组合",compare:"前后对比",quote:"引用",divider:"分隔线",space:"留白",chapter:"章节",parameters:"摄影参数",video:"视频",related:"相关内容",toc:"目录"};
const labels:Record<Layout,string>={Masonry:"等宽瀑布流",Justified:"等高排列",Grid:"网格","Aspect Grid":"固定比例网格",Magazine:"杂志","Full Width":"全宽",Split:"双栏",Editorial:"图文并排",Carousel:"横向滚动",Slideshow:"幻灯片",Mosaic:"拼贴",Mixed:"混合"};
const sizes={desktop:1280,tablet:820,mobile:390};
const devices:Record<Device,string>={desktop:"桌面",tablet:"平板",mobile:"手机"};
const tabs=["页面","结构","区块","素材","模板"] as const;

const storage="frayo.creative.presets.1";
const styleKey=(d:Device)=>d==="desktop"?"style":d;
const newText=():Block=>({id:uid(),version:1,kind:"text",text:""});
const insert=<T,>(list:T[],at:number,...items:T[])=>[...list.slice(0,at),...items,...list.slice(at)];
export function move<T>(list:T[],from:number,to:number){
  if(from<0||from>=list.length||to<0||to>list.length)return list;
  return insert(list.filter((_,i)=>i!==from),to>from?to-1:to,list[from]);
}
export function separate(block:Block,index:number,between:Block):Block[]{
  const shots=block.shots??[];
  if(index<=0)return [between,block];
  if(index>=shots.length)return [block,between];
  return [{...block,shots:shots.slice(0,index)},between,
    {...block,id:uid(),text:undefined,rich:undefined,shots:shots.slice(index)}];
}
function title(b:Block){return b.kind==="photos"?(labels[b.layout??"Grid"]+" · "+(b.shots?.length??0)+" 张"):b.text?.slice(0,16)||names[b.kind];}

export function Editor({site,page,change,open,undo,redo,canUndo,canRedo,preview}:EditorProps){
  const [tab,setTab]=useState<typeof tabs[number]>(page.blocks.some(b=>b.shots?.length)?"模板":page.blocks.length?"结构":"页面");
  const [device,setDevice]=useState<Device>("desktop");
  const [selection,setSelection]=useState("");
  const [photo,setPhoto]=useState<number>();
  const [zoom,setZoom]=useState(0);
  const [available,setAvailable]=useState(760);
  const [trial,setTrial]=useState<Preset>();
  const [mode,setMode]=useState<"simple"|"keep"|"groups">("simple");
  const [name,setName]=useState("");
  const [note,setNote]=useState("");
  const [presets,setPresets]=useState<Record<string,Preset>>(()=>{
    try{return JSON.parse(localStorage.getItem(storage)??"{}")??{}}catch{return {}}
  });
  const [source,setSource]=useState<Drag>();
  const [marker,setMarker]=useState<number>();
  const [left,showLeft]=useState(true);
  const [right,showRight]=useState(true);
  const [narrow,compact]=useState(()=>window.innerWidth<=960);
  const [side,prefer]=useState<"left"|"right">("left");
  const leftVisible=left&&(!narrow||side==="left");
  const rightVisible=right&&(!narrow||side==="right");
  const inspector=useRef<HTMLElement>(null);
  function setLeft(value:boolean){showLeft(value);if(value)prefer("left")}
  function setRight(value:boolean){showRight(value);if(value)prefer("right")}
  useEffect(()=>{
    const query=window.matchMedia("(max-width: 960px)");
    const update=()=>compact(query.matches);
    query.addEventListener("change",update);
    return ()=>query.removeEventListener("change",update);
  },[]);
  const scroller=useRef<HTMLDivElement>(null);
  const blocks=page.blocks;
  const at=blocks.findIndex(b=>b.id===selection);
  const block:Block|undefined=at>=0?blocks[at]:undefined;
  const shots=block?.shots??[];
  const shot=photo==null?undefined:shots[photo];
  const media=site.media.find(m=>m.id===shot?.id);
  const key=styleKey(device);
  const current=shot??block??page;
  const style:Style={...(shot?{ratio:block?.[key]?.ratio??block?.style?.ratio,fit:block?.[key]?.fit??block?.style?.fit}:{}),...current.style,...current[key]};
  const shown=trial&&tryTemplate(page,trial,trial.layout??templates[trial.template]?.layout,mode);
  const samples=blocks.filter(b=>!(b[key]?.hidden??b.style?.hidden)).flatMap(b=>b.shots??[]).filter(s=>!(s[key]?.hidden??s.style?.hidden))
    .slice(0,4).flatMap(s=>site.media.find(m=>m.id===s.id)??[]);
  const draft=page.draft||(page.mode==="Blog"&&!page.published);
  const pageType=page.blogIndex?"博客列表":page.mode==="Blog"?"文章":page.mode==="Story"?"图文故事":"摄影专题";
  useEffect(()=>{inspector.current?.scrollTo(0,0)},[page.id,selection,photo]);
  const width=sizes[device];
  const scale=zoom||Math.min(1,(available-32)/width);
  useEffect(()=>{
    const el=scroller.current!;
    const observer=new ResizeObserver(()=>setAvailable(el.clientWidth));
    observer.observe(el);return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{setSelection("");setPhoto(undefined);setTrial(undefined);setMode("simple");setNote("");setSource(undefined);setMarker(undefined);scroller.current?.scrollTo(0,0)},[page.id]);
  function select(id:string,index?:number,focus=false){
    setSelection(id);setPhoto(index);
    if(index!=null||(!focus&&id!==selection)||(focus&&id&&blocks.some(b=>b.id===id&&b.kind!=="photos"&&b.kind!=="compare")))setRight(true);
    if(focus)requestAnimationFrame(()=>{
      const node=Array.from(scroller.current?.querySelectorAll<HTMLElement>("[data-block]")??[]).find(e=>e.dataset.block===id);
      node?.scrollIntoView({block:"nearest",inline:"nearest"});
    });
  }
  function save(next:Page){change({...site,pages:site.pages.map(p=>p.id===page.id?next:p)});}
  function replace(next:Block){save({...page,blocks:blocks.map(b=>b.id===next.id?next:b)});}
  function patch(data:Partial<Block>){if(block)replace({...block,...data});}
  function patchShot(data:Partial<Shot>){patch({shots:shots.map((s,i)=>i===photo?{...s,...data}:s)});}
  function appearance(data:Style|undefined){
    const target={[key]:data?{...current[key],...data}:undefined};
    if(shot)patchShot(target);else if(block)patch(target);else save({...page,...target});
  }
  function update(data:Style){appearance(data);}
  function add(b:Block,pos=at<0?blocks.length:at+1){
    save({...page,blocks:insert(blocks,pos,b)});select(b.id,undefined,true);
    if(b.kind==="photos"||b.kind==="compare"){setLeft(true);setTab("素材");} if(b.kind==="chapter"||b.kind==="heading")setRight(true);
  }
  function addGroup(layout:Layout,columns?:number){
    add({kind:"photos",id:uid(),version:1,layout,shots:[],
      ...(layout==="Editorial"?{text:""}:{}),...(columns?{style:{columns}}:{})});
    setLeft(true);
  }
  function addAll(){
    if(!block||block.kind!=="photos")return;
    const next=site.media.filter(m=>!shots.some(s=>s.id===m.id)).map(m=>({id:m.id}));
    if(!next.length)return;
    patch({shots:[...shots,...next]});
    select(block.id,undefined,true);
  }
  function addTable(){
    add({kind:"text",id:uid(),version:1,text:"",rich:{type:"doc",content:[{type:"table",content:
      Array.from({length:4},(_,i)=>({type:"tableRow",content:["区域","配方","备注"].map(label=>({
        type:i?"tableCell":"tableHeader",content:[{type:"paragraph",content:i?[]:[{type:"text",text:label}]}]
      }))}))}]}});
  }
  function create(kind:Kind,pos?:number){
    const pics=kind==="photos"||kind==="compare";
    add({kind,id:uid(),version:1,...(pics?{layout:templates[page.template]?.layout??"Grid",shots:[]}:
      kind==="space"?{style:{height:64}}:kind==="related"?{target:site.pages.find(p=>p.id!==page.id)?.id}:
      {text:kind==="heading"||kind==="chapter"?names[kind]:""})},pos);
  }
  function addPhoto(id:string,pos?:number){
    if(pos===undefined&&block?.kind==="compare"&&shots.length>=2)return;
    if(pos===undefined&&block&&(block.kind==="photos"||block.kind==="compare")&&(block.kind!=="compare"||shots.length<2)){
      patch({shots:[...shots,{id}]});select(block.id,shots.length,true);
    }else add({id:uid(),kind:"photos",version:1,layout:"Full Width",shots:[{id}]},pos);
  }
  function reorder(from:number,to:number){
    save({...page,blocks:move(blocks,from,to)});
    if(blocks[from])select(blocks[from].id,undefined,true);
  }
  function split(index:number){
    if(!block)return;
    const text=newText();
    save({...page,blocks:blocks.flatMap(b=>b===block?separate(b,index,text):[b])});
    select(text.id,undefined,true);
  }
  function join(){
    if(!block)return;
    patchAndRemove({...block,shots:[...shots,...(blocks[at+1].shots??[])],layout:"Grid"},at+1);
  }
  function patchAndRemove(next:Block,index:number){
    save({...page,blocks:blocks.map(b=>b===block?next:b).filter((_,i)=>i!==index)});
    select(next.id);
  }
  function start(e:DragEvent,d:Drag){
    e.dataTransfer.setData("application/x-frayo-block","1");
    e.dataTransfer.effectAllowed="copyMove";setSource(d);
  }
  function end(){setSource(undefined);setMarker(undefined);}
  function drag(e:DragEvent,pos?:number,drop=false){
    if(!source||shown)return;
    e.preventDefault();e.stopPropagation();
    const node=(e.target as Element).closest<HTMLElement>("[data-block]");
    const i=node?blocks.findIndex(b=>b.id===node.dataset.block):-1;
    const rect=node?.getBoundingClientRect();
    const dest=pos??(i<0||!rect?blocks.length:i+Number(e.clientY>rect.top+rect.height/2));
    if(!drop){setMarker(dest);return;}
    if("block" in source)reorder(blocks.findIndex(b=>b.id===source.block),dest);
    else if("media" in source)addPhoto(source.media,dest);
    else create(source.kind,dest);
    end();
  }
  function propose(p:Preset){
    setTrial(p);
  }
  function remember(){
    if(!name.trim()||Object.hasOwn(presets,name.trim())){setNote("请输入未使用的名称");return;}
    const value={...presets,[name.trim()]:{template:page.template,style:page.style,tablet:page.tablet,mobile:page.mobile,
      layout:page.blocks.find(b=>b.kind==="photos")?.layout}};
    try{localStorage.setItem(storage,JSON.stringify(value));setPresets(value);setName("");setNote("已保存本机模板，不含照片和正文");}
    catch{setNote("无法写入本机模板");}
  }
  function number(label:string,k:keyof Style,min:number,max:number,step=1){
    return <label className="ce-field">{label}<input type="number" min={min} max={max} step={step} placeholder="自动"
      key={selection+":"+photo+device+k} value={typeof style[k]==="number"?Number(style[k]):""}
      onChange={e=>{const v=e.target.value;update({[k]:v===""?undefined:Math.min(max,Math.max(k==="columns"?1:0,+v))});}}
      onBlur={e=>{if(e.target.value!==""&&+e.target.value<min)update({[k]:min});}}/></label>;
  }
  function mediaTile(id:string,i:number){
    const item=site.media.find(m=>m.id===id);
    return <button key={i} aria-label={"第 "+(i+1)+" 张"} aria-pressed={photo===i} draggable
      onClick={()=>setPhoto(i)} onDragStart={e=>e.dataTransfer.setData("application/x-frayo-shot",String(i))}
      onDragOver={e=>e.preventDefault()} onDrop={e=>{
        e.preventDefault();const src=e.dataTransfer.getData("application/x-frayo-shot");
        if(src!==""&&Number(src)<shots.length){patch({shots:move(shots,+src,+src<i?i+1:i)});setPhoto(i);}
        else if(source&&"media" in source){patch({shots:shots.map((s,n)=>n===i?{...s,id:source.media}:s)});setPhoto(i);end();}
      }}>{item?<img src={item.src.replace(/^\/creative\//,"./creative/")} alt={item.alt} draggable={false}/>:"失效"}</button>;
  }
  const group=block?.kind==="photos"||block?.kind==="compare";
  const text=block&&["text","heading","chapter","quote","parameters","video"].includes(block.kind);
  const quickGroups=<div className="ce-palette">
    <button onClick={()=>addGroup("Full Width")}>全宽封面</button>
    <button onClick={()=>addGroup("Split",2)}>双图并排</button>
    <button onClick={()=>addGroup("Grid",3)}>三图组合</button>
    <button onClick={()=>addGroup("Editorial")}>图文并排</button>
    <button onClick={()=>create("compare")}>前后对比</button>
    <button onClick={addTable}>分色表</button>
  </div>;
  return <section className="ce" onDragEnd={end}>
    <div className="ce-bar">
      <button aria-pressed={leftVisible} onClick={()=>setLeft(!leftVisible)}>素材与结构</button>
      <button disabled={!canUndo||!!shown} onClick={undo}>撤销</button><button disabled={!canRedo||!!shown} onClick={redo}>重做</button>
      <div className="seg">{(Object.keys(devices) as Device[]).map(d=><button key={d} aria-pressed={device===d} onClick={()=>{setDevice(d);setZoom(0);}}>{devices[d]}</button>)}</div>
      <select aria-label="画布缩放" value={zoom} onChange={e=>setZoom(+e.target.value)}>{[0,.5,.75,1,1.25].map(n=><option key={n} value={n}>{n?n*100+"%":"适应窗口"}</option>)}</select>
      <button aria-pressed={rightVisible} onClick={()=>setRight(!rightVisible)}>属性</button>
      <button className="primary" disabled={!!shown} onClick={preview}>设备预览</button>
    </div>
    <div className="ce-body">
      {leftVisible&&<aside className="ce-side ce-left">
        <div className="ce-tabs">{tabs.map(t=><button key={t} aria-pressed={tab===t} onClick={()=>{setTab(t);setTrial(undefined);setMode("simple");}}>{t}</button>)}</div>
        {tab==="页面"&&<PageManager site={site} page={page} change={change} open={open}/>}
        {tab==="结构"&&<>
          <button className="ce-full" aria-pressed={!block} onClick={()=>{select("");setRight(true)}}>{page.title||"页面设置"}</button>
          <small>拖动排序 · 点击定位</small>
          {blocks.map((b,i)=><button key={b.id} draggable aria-pressed={selection===b.id}
            className={"ce-full "+(marker===i?"ce-before":"")} onDragStart={e=>start(e,{block:b.id})}
            onDragOver={e=>drag(e,e.clientY>e.currentTarget.getBoundingClientRect().top+e.currentTarget.offsetHeight/2?i+1:i)}
            onDrop={e=>drag(e,marker??i,true)} onClick={()=>select(b.id,undefined,true)}>
            <small>⠿ {i+1}</small><span>{title(b)}</span></button>)}
          <button className={"ce-full "+(marker===blocks.length?"ce-before":"")} onDragOver={e=>drag(e,blocks.length)} onDrop={e=>drag(e,blocks.length,true)} onClick={()=>setTab("区块")}>＋ 插入区块</button>
        </>}
        {tab==="区块"&&<><small>快捷组合</small>{quickGroups}<small>点击插入或拖到画布</small><div className="ce-palette">{(Object.keys(names) as Kind[]).filter(k=>k!=="compare").map(k=><button key={k} draggable onDragStart={e=>start(e,{kind:k})} onClick={()=>create(k)}>{names[k]}</button>)}</div></>}
        {tab==="素材"&&<><small>{site.media.length?group?"点击加入组合，或拖至右侧小图替换":"点击插入，或拖到画布":"请先从顶部「从图库或影集选图」添加照片"}</small>
          {group&&<div className="ce-group-note"><strong>{block.kind==="compare"?"对比 · "+shots.length+"/2":labels[block.layout??"Grid"]+" · "+shots.length+" 张"}</strong>
            {block.kind==="photos"&&site.media.some(m=>!shots.some(s=>s.id===m.id))&&<button onClick={addAll}>加入全部未选素材</button>}
            {block.kind==="compare"&&shots.length>=2&&<small>已选满两张，点画布中的照片可在右侧替换。</small>}
            <button onClick={()=>{setPhoto(undefined);setRight(true)}}>调整整组布局</button></div>}
          <div className="ce-tiles">{site.media.map(m=><button key={m.id} draggable disabled={block?.kind==="compare"&&shots.length>=2} onDragStart={e=>start(e,{media:m.id})} onClick={()=>addPhoto(m.id)}>
            <img loading="lazy" src={m.src.replace(/^\/creative\//,"./creative/")} alt={m.alt||"插入照片"} draggable={false}/></button>)}</div></>}
        {tab==="模板"&&<>
          <small>点选模板，在画布试看当前作品</small>
          {Object.entries(templates).map(([t,v])=><button key={t} className="ce-full" aria-pressed={(shown??page).template===t} onClick={()=>propose({template:t})}><span className="ce-swatch" aria-hidden="true" data-layout={v.layout} data-count={samples.length} style={{background:v.background,color:v.color,fontFamily:v.font}}>
            {samples.length?samples.map((m,i)=><img key={i} alt="" loading="lazy" src={m.src.replace(/^\/creative\//,"./creative/")}/>):"文字"}
          </span><span>{templateName(t)}<small>{labels[v.layout]}</small></span></button>)}
          <h3>我的模板</h3>
          {Object.entries(presets).filter(([,p])=>p&&Object.hasOwn(templates,p.template)).map(([n,p])=><button key={n} className="ce-full" onClick={()=>propose(p)}>{n}</button>)}
          <input placeholder="新模板名称" maxLength={48} value={name} onChange={e=>setName(e.target.value)}/>
          <button disabled={!!shown} onClick={remember}>另存当前页面样式</button>
          <small role="status">{note}</small>
          <button onClick={()=>propose({template:Object.keys(templates)[0],style:{},tablet:{},mobile:{}})}>恢复默认模板</button>
        </>}
      </aside>}
      <div className="ce-center">
        {shown?<div className="ce-info"><strong>试看 · {templateName(shown.template)}</strong>
          <select aria-label="模板应用范围" value={mode} onChange={e=>setMode(e.target.value as typeof mode)}>
            <option value="simple">主题与常规多图布局</option><option value="keep">仅主题，保留全部布局</option>
            <option value="groups">主题与所有纯图布局</option>
          </select><button onClick={()=>{setTrial(undefined);setMode("simple")}}>取消</button>
          <button className="primary" onClick={()=>{save(shown);setTrial(undefined);setMode("simple");}}>确认应用</button>
          <span className="ce-explain">仅当前页 · {shown.blocks.filter((b,i)=>b.layout!==blocks[i].layout).length} 组改变排列，保留图文和每张图的裁切设置。{trial?.style?"本机模板会替换页面样式。":""}可撤销。</span></div>:
          <div className="ce-info"><button className="ce-current" title={page.title+" · 页面与导航"} onClick={()=>{setLeft(true);setTab("页面")}}>{pageType} · {page.title||"未命名"}</button>
          {draft&&<button className="ce-draft" onClick={()=>{setLeft(true);setTab("页面")}}>草稿 · 未纳入版本</button>}
          {block&&<button draggable onDragStart={e=>start(e,{block:block.id})}>⠿ 移动区块</button>}
          <button onClick={()=>create("text")}>＋ 正文</button><button onClick={()=>create("photos")}>＋ 图组</button><button onClick={()=>create("chapter")}>＋ 章节</button><button onClick={()=>{setLeft(true);setTab("区块")}}>更多区块</button></div>}
        <div ref={scroller} className="ce-scroll" onDragOver={e=>drag(e)} onDrop={e=>drag(e,undefined,true)}>
          {marker!=null&&<div className="ce-drop" role="status">{marker===blocks.length?"放到页面末尾":"插入到第 "+(marker+1)+" 个区块前"}</div>}
          <div className="ce-paper" style={{width,zoom:Math.max(.15,scale)}} onClickCapture={e=>{
            if(shown)return;
            const el=e.target as Element;
            const index=el.closest<HTMLElement>("[data-shot]")?.dataset.shot;
            const target=el.closest<HTMLElement>("[data-block]")?.dataset.block;
            if(target&&index!=null)select(target,Number(index));
            if(index==null)select(target??"");
          }}>
            <PageCanvas site={site} page={shown??page} device={device} selected={shown?undefined:block?.id}
              select={shown?undefined:id=>{if(id!==selection)setSelection(id);}}
              edit={shown?undefined:replace}/>
          </div>
          {!blocks.length&&!shown&&<button className="primary" onClick={()=>{setLeft(true);setTab("区块")}}>选择第一个区块</button>}
        </div>
      </div>
      {rightVisible&&<aside ref={inspector} className="ce-side ce-right">
        <fieldset disabled={!!shown}>
          <div className="ce-row">
            <button aria-pressed={!block} onClick={()=>select("")}>页面</button>
            {block&&<button aria-pressed={!shot} onClick={()=>setPhoto(undefined)}>{names[block.kind]}</button>}
            {shot&&<strong>照片 {(photo??0)+1}</strong>}
          </div>
          <small>{device==="desktop"?"默认样式 · 其他设备继承":devices[device]+"专属样式"}</small>
          {device!=="desktop"&&<button disabled={!current[key]} onClick={()=>appearance(undefined)}>恢复默认样式</button>}
          {!block&&<>
            <label>页面标题<input value={page.title} onChange={e=>save({...page,title:e.target.value})}/></label>
            <label>简介<textarea rows={2} value={page.description??""} onChange={e=>save({...page,description:e.target.value})}/></label>
            {!!site.media.length&&<label>页面封面<select value={page.cover??""} onChange={e=>save({...page,cover:e.target.value||undefined})}>
              <option value="">默认</option>{site.media.map((m,i)=><option key={m.id} value={m.id}>{i+1} · {m.alt||"作品"}</option>)}
            </select></label>}
            <button onClick={()=>{setLeft(true);setTab("模板")}}>更换模板 · {templateName(page.template)}</button>
            <button onClick={()=>{setLeft(true);setTab("页面")}}>页面信息与导航</button>
          </>}
          {block&&!shot&&<div className="ce-row">
            <button disabled={!at} onClick={()=>reorder(at,at-1)}>上移</button>
            <button disabled={at===blocks.length-1} onClick={()=>reorder(at,at+2)}>下移</button>
            <button onClick={()=>add({...structuredClone(block),id:uid()})}>复制</button>
            <button onClick={()=>{save({...page,blocks:blocks.filter(b=>b!==block)});select("");}}>删除区块</button>
          </div>}
          {text&&block&&!block.rich&&<textarea key={block.id} autoFocus={block.kind==="chapter"||block.kind==="heading"} onFocus={e=>{if(block.text===names[block.kind])e.target.select()}} rows={3} aria-label="区块文字" placeholder="在这里或画布内输入文字" value={block.text??""} onChange={e=>patch({text:e.target.value})}/>}
          {block?.kind==="related"&&<select aria-label="关联页面" value={block.target??""} onChange={e=>patch({target:e.target.value})}>
            <option value="">选择页面</option>{site.pages.filter(p=>p.id!==page.id).map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select>}
          {group&&block&&<>
            <button onClick={()=>{setLeft(true);setTab("素材")}}>＋ 从素材选图</button>
            {shots.length>0&&<><small>点击调整单张 · 拖动小图排序</small>
              <div className="ce-tiles">{shots.map((s,i)=>mediaTile(s.id,i))}</div></>}
            {block.kind==="photos"&&!shot&&<>
              <label className="ce-field">排列<select value={block.layout??"Grid"} onChange={e=>patch({layout:e.target.value as Layout})}>
                {layouts.map(l=><option key={l} value={l}>{labels[l]}</option>)}</select></label>
              {block.layout==="Editorial"&&<>
                {!block.rich&&<textarea aria-label="图文说明" value={block.text??""} onChange={e=>patch({text:e.target.value})}/>}
                <label><input type="checkbox" checked={!!style.reverse} onChange={e=>update({reverse:e.target.checked})}/>图文换位</label>
              </>}
              <div className="ce-row"><button onClick={()=>patch({layout:"Split",style:{...block.style,columns:2}})}>双图</button><button onClick={()=>patch({layout:"Grid",style:{...block.style,columns:3}})}>三图</button></div>
              {number("列数","columns",1,12)}
              {blocks[at+1]?.kind==="photos"&&!blocks[at+1].text&&!blocks[at+1].rich&&block.layout!=="Editorial"&&
                <button onClick={join}>与下一组图片合并</button>}
            </>}
            {shot&&photo!=null&&<>
              <label>替换图片<select value={shot.id} onChange={e=>patchShot({id:e.target.value})}>
                {site.media.map((m,i)=><option key={m.id} value={m.id}>{i+1} · {m.alt||"照片"}</option>)}</select></label>
              <label>图注<input value={shot.caption??""} onChange={e=>patchShot({caption:e.target.value})}/></label>
              {block.kind==="photos"&&<div className="ce-row"><button onClick={()=>split(photo)}>图前插文字</button>
                <button onClick={()=>split(photo+1)}>图后插文字</button></div>}
              <button onClick={()=>{patch({shots:shots.filter((_,i)=>i!==photo)});setPhoto(undefined);}}>移除此图</button>
              <button disabled={page.cover===shot.id} onClick={()=>save({...page,cover:shot.id})}>{page.cover===shot.id?"当前页面封面":"设为页面封面"}</button>
              {media&&<small>原图 {media.width} × {media.height} · {(media.width/Math.max(1,media.height)).toFixed(2)}:1</small>}
            </>}
            <label className="ce-field">画幅<select value={style.ratio??""} onChange={e=>update({ratio:e.target.value})}>
              <option value="">原始比例</option>{["1/1","3/2","4/3","16/9","2/3","3/4","9/16","21/9"].map(r=><option key={r} value={r}>{r.replace("/",":")}</option>)}
              {style.ratio&&!style.ratio.includes("/")&&<option value={style.ratio}>自定义</option>}</select></label>
            <label className="ce-field">自定义宽高比<input type="number" placeholder="例如 1.85" min={0.1} max={8} step={0.01} key={selection+":"+photo+device+"ratio"}
              defaultValue={style.ratio?.includes("/")?"":style.ratio} onBlur={e=>{
                if(e.target.value&&e.target.validity.valid)update({ratio:e.target.value});
              }}/></label>
            <label className="ce-field">显示<select value={style.fit??"cover"} onChange={e=>update({fit:e.target.value as Style["fit"]})}>
              <option value="contain">完整显示</option><option value="cover">填充裁切</option></select></label>
            {style.fit!=="contain"&&<>
              <small>可在画布拖动图片调整裁切焦点</small>
              {number("水平焦点 %","x",0,100)}{number("垂直焦点 %","y",0,100)}
            </>}
            {number("圆角","radius",0,200)}
          </>}
          {(text||!block)&&<>
            {number("字号","size",8,180)}{number("字重","weight",100,900,100)}{number("行高","line",1,4,.1)}
            <label className="ce-field">文字颜色<input type="color" value={style.color??"#21242a"} onChange={e=>update({color:e.target.value})}/></label>
          </>}
          <details className="ce-advanced"><summary>尺寸与间距</summary>
          {number(shot?"宽度 %":"最大宽度","width",1,shot?100:3000)}
          {(group||block?.kind==="space")&&number("高度","height",0,2000)}
          {number("间距","gap",0,240)}{number("边距","margin",0,400)}
          <label className="ce-field">对齐<select value={style.align??""} onChange={e=>update({align:e.target.value as Style["align"]||undefined})}>
            <option value="">默认</option><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option></select></label>
          {!shot&&<label className="ce-field">背景颜色<input type="color" value={style.background??"#ffffff"} onChange={e=>update({background:e.target.value})}/></label>}
          </details>
          {block&&<label><input type="checkbox" checked={!!style.hidden} onChange={e=>update({hidden:e.target.checked})}/>隐藏{shot?"照片":"区块"}</label>}
          <button onClick={()=>appearance(undefined)}>清除当前样式</button>
        </fieldset>
      </aside>}
    </div>
  </section>;
}
