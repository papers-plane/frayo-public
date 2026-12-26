import {useEffect,useState,type CSSProperties} from "react";
import {PhotoLayout,templates} from "./Layout";
import {BlogIndex,Rich} from "./Blog";
import type {Site,Page,Block,Device} from "./types";
import "./renderer.css";

export function PageCanvas({site,page,device,selected,select,edit,open}:{
 site:Site;page:Page;device:Device;selected?:string;select?:(id:string)=>void;edit?:(b:Block)=>void;open?:(id:string)=>void
}){
 const theme=templates[page.template]??templates["Minimal Portfolio"];
 const key=device==="desktop"?"style":device;
 const p={...page.style,...page[key]};
 const mobile=device==="mobile";
 const chapters=page.blocks.filter(b=>["chapter","heading"].includes(b.kind)&&!({...b.style,...b[key]}).hidden);
 const navigate=(id:string)=>document.getElementById("anchor-"+id)?.scrollIntoView({block:"start"});
 const index=page.mode==="Blog";
 const blogList=index?site.pages.find(a=>a.blogIndex&&!a.draft):undefined;
 const home=site.home??site.pages[0].id;
 const logo=site.media.find(m=>m.id===site.logo);
 const cover=site.media.find(m=>m.id===(page.cover??(page.id===home?site.cover:undefined)));
 return <article className="paper4" data-blog={page.mode==="Blog"?page.template:undefined} data-view={device}
 style={{backgroundColor:p.background||theme.background,color:p.color||theme.color,fontFamily:theme.font}}>
 <div style={{maxWidth:p.width||theme.width,margin:"auto",padding:p.margin??(mobile?18:36)}}>
 <nav className="mast4"><b><button onClick={()=>open?.(home)}>{logo&&<img width={36} height={36} style={{verticalAlign:"middle",objectFit:"contain",marginRight:8}} src={logo.src.replace(/^\/creative\//,"./creative/")} alt=""/>}{site.title}</button></b>{site.pages.filter(a=>!a.archived&&a.nav!==false).map(a=><button key={a.id} aria-current={page.id===a.id} onClick={()=>open?.(a.id)}>{a.title}</button>)}</nav>
 {blogList&&open&&<nav className="mast4"><button onClick={()=>open(blogList.id)}>← 返回{blogList.title||"文章列表"}</button></nav>}
 <header style={{textAlign:p.align}}><div className="kicker4">{[page.category||page.mode,page.author,page.date].filter(Boolean).join("  /  ")}</div>
 <h1 style={{fontSize:p.size,fontWeight:p.weight,lineHeight:p.line}}>{page.title}</h1>
 {page.description&&<p>{page.description}</p>}</header>
 {page.id===home&&site.description&&<p>{site.description}</p>}
 {cover&&page.blocks[0]?.shots?.[0]?.id!==cover.id&&<img style={{width:"100%"}} src={cover.src.replace(/^\/creative\//,"./creative/")} alt={cover.alt}/>}
 {page.blocks.map(b=>{
 const s={...b.style,...b[key]};
 if(s.hidden)return null;
 const active=selected===b.id;
 const style:CSSProperties={maxWidth:s.width,marginBlock:s.margin??p.gap??theme.gap,color:s.color,backgroundColor:s.background,fontSize:s.size,fontWeight:s.weight,lineHeight:s.line,textAlign:s.align};
 const rich=<Rich block={b} edit={active?edit:undefined}/>;
 const photos=<PhotoLayout block={{...b,layout:b.layout??theme.layout,style:{gap:theme.gap,...b.style}}} media={site.media} device={device} onFocus={edit?(i,x,y)=>edit({...b,shots:b.shots?.map((a,j)=>j===i?{...a,[key]:{...a[key],x,y}}:a)}):undefined}/>;
 const target=site.pages.find(a=>a.id===b.target);
 return <section key={b.id} id={"anchor-"+b.id} data-block={b.id} style={style} data-current={active}
 onClick={()=>select?.(b.id)}>
 {b.kind==="text"?rich:b.kind==="photos"||b.kind==="compare"?
 b.layout==="Editorial"&&(b.text||b.rich||active&&edit)?<div style={{display:"flex",gap:s.gap??24,alignItems:"center",flexDirection:mobile?(s.reverse?"column-reverse":"column"):(s.reverse?"row-reverse":"row")}}><div style={{flex:1,minWidth:0,width:"100%"}}>{photos}</div><div style={{flex:1,minWidth:0}}>{rich}</div></div>:<>{photos}{(b.text||b.rich)&&rich}</>:
 b.kind==="heading"||b.kind==="chapter"?<h2 style={{fontSize:s.size,fontWeight:s.weight}}>{b.text}</h2>:
 b.kind==="quote"?<blockquote>{b.text}</blockquote>:b.kind==="divider"?<hr/>:b.kind==="space"?<div style={{height:s.height??48}}/>:
 b.kind==="toc"?<nav className="mast4">{chapters.map(c=><button key={c.id} onClick={()=>navigate(c.id)}>{c.text}</button>)}</nav>:
 b.kind==="related"?target?<button onClick={()=>open?.(target.id)}>↗ {target.title}</button>:null:
 b.kind==="video"?<p>视频占位 · {b.text}</p>:<pre>{b.text}</pre>}
 </section>})}
 {(index||page.blogIndex)&&<BlogIndex site={site} page={page} open={id=>open?.(id)}/>}
 <footer className="mast4">© {site.title} <button onClick={e=>e.currentTarget.closest("article")?.scrollIntoView()}>回到页首 ↑</button></footer>
 </div></article>
}
export function Reader({site,initial,device}:{site:Site;initial:string;device:Device}){
 const route=()=>!document.querySelector(".cs4-shell")&&location.hash.startsWith("#/")?site.pages.find(a=>"#/"+encodeURIComponent(a.slug)===location.hash)?.id??"missing":undefined;
 const [id,set]=useState(route()??initial);
 const page=site.pages.find(a=>a.id===id)??site.pages[0];
 useEffect(()=>{const sync=()=>set(route()??initial);window.addEventListener("hashchange",sync);return()=>window.removeEventListener("hashchange",sync)},[site,initial]);
 useEffect(()=>{const old=document.title;document.title=page.seoTitle||page.title;return()=>{document.title=old}},[page]);
 if(id==="missing")return <main style={{padding:40}}>找不到该页面。<button onClick={()=>{location.hash="";set(site.home??site.pages[0].id)}}>返回首页</button></main>;
 return <PageCanvas key={page.id} site={site} page={page} device={device} open={i=>{set(i);if(!document.querySelector(".cs4-shell"))location.hash="/"+encodeURIComponent(site.pages.find(a=>a.id===i)!.slug);document.querySelector(".cs4-scroll")?.scrollTo(0,0);window.scrollTo(0,0)}}/>
}
