import {useEffect,useRef,useState} from "react";
import {uid,type Page,type Site,type Block} from "./types";
import "./picker.css";

// A page may repeat a hero in several chapters. Reuse the first occurrence,
// never the chapter's caption, responsive overrides or crop coordinates.
export function pagePhotos(source:Page){
  const ordered=new Set<string>();
  for(const block of source.blocks){
    if(block.style?.hidden)continue;
    for(const shot of block.shots??[])if(!shot.style?.hidden)ordered.add(shot.id);
  }
  if(source.cover)ordered.add(source.cover);
  return [...ordered];
}

export function reuse(site:Site,target:Page,ids:string[],compare:boolean):Site{
  const known=new Set(site.media.map(m=>m.id));
  const shots=[...new Set(ids)].filter(id=>known.has(id)).map(id=>({id}));
  if(!shots.length||shots.length>30||(compare&&shots.length!==2))return site;
  const block:Block={id:uid(),version:1,kind:compare?"compare":"photos",layout:"Full Width",shots};
  return {...site,pages:site.pages.map(p=>p.id===target.id?{...p,blocks:[...p.blocks,block]}:p)};
}

type Props={site:Site;page:Page;close:()=>void;accept:(site:Site)=>void};
export function ReusePhotos({site,page,close,accept}:Props){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const node=ref.current!;node.showModal();return()=>node.close()},[]);
  const media=new Map(site.media.map(m=>[m.id,m]));
  const sources=site.pages.filter(p=>p.id!==page.id&&pagePhotos(p).length);
  const [source,choose]=useState(sources.find(p=>p.mode==="Gallery")?.id??sources[0]?.id??"");
  const [selected,select]=useState<string[]>([]);
  const [offset,move]=useState(0);
  const current=sources.find(p=>p.id===source);
  const ids=(current?pagePhotos(current):[...media.keys()]).filter(id=>media.has(id));
  const present=new Set(page.blocks.flatMap(b=>b.shots?.map(s=>s.id)??[]));
  const batch=ids.slice(offset,offset+30);
  const group=selected.length?selected:batch.filter(id=>!present.has(id));
  const pair=selected.length?selected:batch.slice(0,2);
  function turn(n:number){move(n);select([])}
  return <dialog className="cs-picker" ref={ref} onCancel={close} aria-label="复用本站照片">
    <fieldset>
      <div className="pick-row"><h2>复用本站照片</h2><button onClick={close}>关闭</button></div>
      <div className="pick-row">
        <label>照片来源 <select value={source} onChange={e=>{choose(e.target.value);turn(0)}}>
          {sources.map(p=><option key={p.id} value={p.id}>{p.title}{p.draft?"（草稿）":""}</option>)}
          <option value="">全部网站素材</option>
        </select></label>
        <small>加入「{page.title}」末尾 · 图注、裁切独立编辑</small>
      </div>
      <small>可直接加入整组，默认跳过本页已有照片。也可按需要的顺序点选。</small>
      <div className="pick-grid">{batch.map((id,i)=>{
        const m=media.get(id)!;
        const at=selected.indexOf(id);
        return <button key={id} aria-pressed={at>=0} onClick={()=>select(at<0?[...selected,id]:selected.filter(k=>k!==id))}>
          <img loading="lazy" src={m.src.replace(/^\/creative\//,"./creative/")} alt={m.alt}/>
          <span>{at>=0?"✓ 已选 "+(at+1):"第 "+(offset+i+1)+" 张"}{present.has(id)?" · 本页已用":""}</span>
        </button>
      })}</div>
      {ids.length>30&&<div className="pick-row"><small>{offset+1}–{offset+batch.length} / {ids.length} · 每批单独加入</small>
        <button disabled={!offset} onClick={()=>turn(offset-30)}>上一批</button>
        <button disabled={offset+30>=ids.length} onClick={()=>turn(offset+30)}>下一批</button></div>}
      <div className="pick-row">
        <button disabled={!selected.length} onClick={()=>select([])}>清空选择</button>
        <button disabled={pair.length!==2} onClick={()=>accept(reuse(site,page,pair,true))}>{selected.length?"所选两张":"前两张"}做前后对比</button>
        <button className="primary" disabled={!group.length} onClick={()=>accept(reuse(site,page,group,false))}>
          {selected.length?"加入所选":group.length?"加入未用照片":"本页已全部使用"}{group.length?" · "+group.length+" 张":""}</button>
      </div>
    </fieldset>
  </dialog>
}
