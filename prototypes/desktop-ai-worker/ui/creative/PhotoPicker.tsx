import {useEffect,useRef,useState} from "react";
import {Picture} from "../studio/catalog";
import {catalogId,displayed,covered,type Album,type Photo} from "../studio/model";
import {loadPhotoPage,type PhotoCursor} from "../photoPages";
import {rendition} from "./importStory";
import {localPhotos} from "./files";
import {uid,type Site,type Media,type Page,type Layout} from "./types";
import "./picker.css";

export function selectedPhotos(album:Album){
  const unique=new Set(displayed(album));
  return [...unique].flatMap(key=>{
    const photo=album.refs[key];
    return album.edits[key]?.flag!=="排除"&&photo?.sha===key?[photo]:[];
  });
}

export function insertMedia(site:Site,page:Page,items:Media[],layout:Layout|"assets"|"banner",album?:Album):Site{
  const media=[...new Map([...items,...site.media].map(m=>[m.id,m])).values()];
  if(layout==="assets")return {...site,media};
  const shots=items.map(m=>({id:m.id,caption:album?.edits[m.id.slice(6)]?.caption}));
  return {...site,media,pages:site.pages.map(p=>p.id!==page.id?p:{...p,blocks:[...p.blocks,{
    id:uid(),version:1,kind:"photos",shots,layout:layout==="banner"?"Full Width":layout,
    ...(layout==="banner"?{style:{ratio:"16/9",fit:"cover" as const},mobile:{ratio:"4/3"}}:{})
  }]})};
}

type Props={albums:Album[];site:Site;page:Page;accept:(next:Site)=>void;close:()=>void;story:(a:Album)=>void};
export function PhotoPicker({albums,site,page,accept,close,story}:Props){
  const modal=useRef<HTMLDialogElement>(null);
  const initial=albums.find(a=>a.id===localStorage.last)??albums.find(a=>a.order.length)??albums[0];
  const [source,setSource]=useState(initial?.id??"");
  const [kind,view]=useState<"精选"|"图库"|"网站素材">(initial?"精选":"网站素材");
  const [raw,setRaw]=useState<Photo[]>([]);
  const [cursor,setCursor]=useState<PhotoCursor|null>(null);
  const [limit,more]=useState(60);
  const [selection,select]=useState<string[]>([]);
  const [layout,arrange]=useState<Layout|"assets"|"banner">("Full Width");
  const [busy,status]=useState("");
  const [error,fail]=useState("");
  const album=albums.find(a=>a.id===source);
  const picks=album?selectedPhotos(album):[];
  const stored=new Map(site.media.map(m=>[m.id,m]));
  const photos=new Map((kind==="精选"?picks:raw).map(p=>["photo-"+p.sha,p]));
  const ids=kind==="网站素材"?[...stored.keys()]:[...photos.keys()];
  const refs=new Map<string,Set<string>>();
  for(const p of site.pages){
    for(const id of [p.cover,...p.blocks.flatMap(b=>b.shots?.map(s=>s.id)??[])]){
      if(!id)continue;
      if(!refs.has(id))refs.set(id,new Set());
      refs.get(id)!.add(p.id);
    }
  }
  useEffect(()=>{const d=modal.current!;d.showModal();return()=>d.close()},[]);
  function reset(){select([]);more(60);fail("");setRaw([]);setCursor(null)}
  async function browse(a:Album,next:PhotoCursor|null){
    status("正在读取图库…");fail("");
    try{
      const result=await loadPhotoPage(catalogId(a),next);
      if(result.reset){reset();throw Error()}
      const fresh=(result.photos as Photo[]).filter(p=>p.sha&&(covered(p,a)||a.pins.includes(p.sha)));
      setRaw(next?[...raw,...fresh]:fresh);setCursor(result.nextCursor);
    }catch{fail("图库已变化或不可用，请重新打开图库。已加入网站的素材仍可使用。")}
    finally{status("")}
  }
  async function add(){
    fail("");
    const items:Media[]=[];
    try{
      for(const id of selection){
        status("准备网站素材 "+(items.length+1)+" / "+selection.length);
        const cached=stored.get(id);
        const p=photos.get(id);
        if(cached)items.push(cached);
        else if(album&&p&&!p.missing)items.push(await rendition(catalogId(album),p));
        else throw Error();
      }
      accept(insertMedia(site,page,items,layout,kind==="网站素材"?undefined:album));
    }catch{fail("第 "+(items.length+1)+" 张照片无法读取，本次未加入。请恢复原目录后重新扫描，或取消选择该照片。")}
    finally{status("")}
  }
  const visible=ids.slice(0,limit);
  const usable=visible.filter(id=>stored.has(id)||!photos.get(id)?.missing);
  return <dialog ref={modal} className="cs-picker" aria-label="从图库或影集选图" onCancel={e=>{if(busy)e.preventDefault();else close()}}>
    <fieldset disabled={!!busy}>
      <div className="pick-row"><h2>从图库或影集选图</h2><button onClick={close}>关闭</button></div>
      <div className="pick-row">
        {albums.length>0&&<select aria-label="来源影集" value={source} onChange={e=>{
          reset();setSource(e.target.value);view("精选");
        }}>{albums.map(a=><option key={a.id} value={a.id}>{a.title}</option>)}</select>}
        <div className="seg">{(["精选","图库","网站素材"] as const).map(k=><button key={k} aria-pressed={kind===k}
          disabled={!album&&k!=="网站素材"} onClick={()=>{reset();view(k);if(k==="图库"&&album)void browse(album,null)}}>
          {k==="精选"?"当前精选 "+picks.length:k==="网站素材"?k+" "+stored.size:k}</button>)}</div>
        {album&&kind==="精选"&&picks.length>0&&<button onClick={()=>story(album)}>导入完整故事</button>}
      </div>
      <div className="pick-row"><small>加入「{page.title}」 · 已选 {selection.length} / 30</small>
        <button disabled={!usable.length} onClick={()=>select([...new Set([...selection,...usable])].slice(0,30))}>批量选择前 30 张</button>
        <button disabled={!selection.length} onClick={()=>select([])}>清空选择</button>
      </div>
      <div className="pick-grid">
        {!visible.length&&!busy&&<p>{kind==="精选"?"暂时没有可见精选。请在选片页标为精选，或切换到图库。":kind==="图库"?"本批暂无可用照片。":"可在下方直接导入文件，也可从图库或影集选择。"}</p>}
        {visible.map((id,i)=>{
          const m=stored.get(id),p=photos.get(id),at=selection.indexOf(id);
          const uses=refs.get(id);
          return <button key={id} aria-pressed={at>=0} disabled={(!m&&p?.missing)||(at<0&&selection.length>=30)}
            onClick={()=>select(at<0?[...selection,id]:selection.filter(k=>k!==id))}>
            {m?<img loading="lazy" src={m.src.replace(/^\/creative\//,"./creative/")} alt={m.alt}/>:p&&album?<Picture p={p} library={catalogId(album)}/>:null}
            <span>{at>=0?"✓ "+(at+1)+" · ":""}{p?.path.split(/[\\/]/).pop()||m?.alt||"照片 "+(i+1)}</span>
            <small>{uses?.has(page.id)?"本页已引用":uses?.size?uses.size+" 页已引用":m?"已加入网站":p?.missing?"原片离线":"未加入"}</small>
          </button>
        })}
        {limit<ids.length?<button onClick={()=>more(limit+60)}>显示更多照片</button>:
          cursor&&album&&<button onClick={()=>void browse(album,cursor)}>加载下一批</button>}
      </div>
      <div className="pick-row">
        <label>加入方式 <select value={layout} onChange={e=>arrange(e.target.value as typeof layout)}>
          <option value="Full Width">原比例全宽</option><option value="banner">横幅 16:9</option>
          <option value="Split">双栏</option><option value="Grid">网格</option><option value="Justified">等高排列</option>
          <option value="assets">仅加入网站素材</option></select></label>
        <button className="primary" disabled={!selection.length} onClick={()=>void add()}>{layout==="assets"?"加入网站素材":"加入当前页"} · {selection.length} 张</button>
      </div>
      <small>同一素材只保存一份网站预览。原片离线时仍可复用、预览和保存本地版本。提交审核前请按发布页提示检查来源。</small>
      <label className="pick-direct">直接导入网站素材 <input type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={async e=>{
        const files=Array.from(e.target.files??[]);if(!files.length)return;
        e.target.value="";status("正在制作本机预览…");fail("");
        try{accept({...site,media:await localPhotos(files,site.media)})}
        catch(ex){fail(ex instanceof Error&&/[一-龥]/.test(ex.message)?ex.message:"导入失败，请检查文件格式")}
        finally{status("")}
      }}/></label>
      {busy&&<small role="status">{busy}</small>}{error&&<small role="alert">{error}</small>}
    </fieldset>
  </dialog>;
}
