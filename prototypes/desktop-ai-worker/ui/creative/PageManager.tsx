import {useState} from "react";
import {templateName} from "./templateTrial";
import {templates} from "./Layout";
import {uid,type Page,type EditorProps,type Site} from "./types";

type Props=Pick<EditorProps,"site"|"page"|"change"|"open">;
const kinds = ["摄影专题","图文故事","博客列表","博客文章","关于我","联系方式","空白页"] as const;
type Kind=typeof kinds[number];
const isDraft=(p:Page)=>p.draft || (p.mode==="Blog"&&!p.published);
const pageLabel=(p:Page)=>p.blogIndex?"博客列表":p.mode==="Blog"?"文章":p.mode==="Gallery"?"摄影":"图文";

export function newPage(kind:Kind,theme?:string):Page{
  const article=kind==="博客文章",blogIndex=kind==="博客列表";
  const mode=article?"Blog":blogIndex||kind==="摄影专题"||kind==="空白页"?"Gallery":"Story";
  const id=uid();
  return {id,mode,title:kind,template:theme||(article||blogIndex?"Minimal Blog":mode==="Story"?"Photo Journal":"Minimal Portfolio"),
    blogIndex,slug:"page-"+id.slice(0,10),draft:!blogIndex,published:false,nav:!article,
    date:article?new Date().toISOString().slice(0,10):undefined,
    blocks:mode==="Gallery"?[]:[{id:uid(),kind:"text",version:1,text:""}]};
}

export function copyPage(page:Page):Page{
  const id=uid();
  const copy=structuredClone(page);
  return {...copy,id,slug:"copy-"+id.slice(0,10),title:page.title+" 副本",published:false,draft:true,nav:false,
    pinned:false,archived:false,blocks:copy.blocks.map(b=>({...b,id:uid(),target:b.target===page.id?id:b.target}))};
}

export function canRemove(site:Site,id:string){
  return site.pages.length>1&&(site.home??site.pages[0].id)!==id&&
    !site.pages.some(p=>p.id!==id&&p.blocks.some(b=>b.kind==="related"&&b.target===id));
}

export function PageManager({site,page,change,open}:Props){
  const [query,search]=useState("");
  const [create,show]=useState(false);
  const [kind,pick]=useState<Kind>("摄影专题");
  const [theme,choose]=useState("");
  const [confirm,ask]=useState("");
  const {pages}=site;
  const index=pages.findIndex(p=>p.id===page.id);
  const home=site.home??pages[0].id;
  const currentHome=home===page.id;
  const draft=isDraft(page);
  const removable=canRemove(site,page.id);
  const matches=pages.filter(p=>[p.title,p.category,...p.tags??[]].join(" ").toLowerCase().includes(query.toLowerCase()));
  const update=(patch:Partial<Page>,extra:Partial<Site>={})=>change({...site,...extra,pages:pages.map(p=>p.id===page.id?{...p,...patch}:p)});
  const invalidSlug=!/^[\p{L}\d_-]+$/u.test(page.slug)||pages.some(p=>p.id!==page.id&&p.slug.toLowerCase()===page.slug.toLowerCase());
  const invalid=invalidSlug||!page.title.trim();
  function add(next:Page){
    change({...site,pages:[...pages,next]});
    show(false);search("");ask("");open(next.id);
  }
  function move(id:string,to:number){
    const from=pages.findIndex(p=>p.id===id);
    if(from<0||from===to||to<0||to>=pages.length)return;
    const next=pages.slice();
    next.splice(to,0,next.splice(from,1)[0]);
    change({...site,home,pages:next});
  }
  function remove(){
    if(!removable||confirm!==page.id)return;
    change({...site,pages:pages.filter(p=>p.id!==page.id)});
    ask("");search("");open(home);
  }
  function artwork(label:string,id:string|undefined,set:(s?:string)=>void){
    return <label>{label}<select value={id??""} onChange={e=>set(e.target.value||undefined)}>
      <option value="">不使用</option>
      {site.media.map((m,i)=><option key={m.id} value={m.id}>{i+1} · {m.alt||"作品"}</option>)}
    </select></label>;
  }
  const choices=Object.keys(templates).map(t=><option key={t} value={t}>{templateName(t)}</option>);
  return <div className="cs-manager">
    <details className="cs-settings"><summary>网站设置</summary>
      <label>站点名称<input value={site.title} onChange={e=>change({...site,title:e.target.value})}/></label>
      <label>网站简介<textarea rows={3} value={site.description??""} onChange={e=>change({...site,description:e.target.value})}/></label>
      {artwork("网站 Logo",site.logo,logo=>change({...site,logo}))}
      {artwork("网站封面",site.cover,cover=>change({...site,cover}))}
      {!site.media.length&&<small>先从图库选图，再设置标志和封面。</small>}
      <label>新页默认模板<select value={site.defaultTemplate??""} onChange={e=>change({...site,defaultTemplate:e.target.value||undefined})}>
        <option value="">按页面类型推荐</option>{choices}
      </select></label>
      <small>保留已有页面的独立模板。</small>
    </details>
    <button className="primary" aria-expanded={create} onClick={()=>show(!create)}>{create?"取消新建":"＋ 新建页面"}</button>
    {create&&<div className="cs-create">
      <label>页面类型<select value={kind} onChange={e=>pick(e.target.value as Kind)}>{kinds.map(k=><option key={k}>{k}</option>)}</select></label>
      <label>起始模板<select value={theme} onChange={e=>choose(e.target.value)}>
        <option value="">{site.defaultTemplate?templateName(site.defaultTemplate):"自动推荐"}</option>{choices}</select></label>
      <button onClick={()=>add(newPage(kind,theme||site.defaultTemplate))}>创建{kind}</button>
    </div>}
    <input aria-label="查找页面" placeholder="标题、分类或标签" value={query} onChange={e=>search(e.target.value)}/>
    <small>拖动页面调整导航顺序</small>
    <nav aria-label="页面和文章列表">
      {!matches.length&&<small>没有找到匹配的页面</small>}
      {matches.map(p=><button key={p.id} aria-pressed={p.id===page.id} draggable
        onDragStart={e=>e.dataTransfer.setData("application/x-frayo-page",p.id)}
        onDragOver={e=>e.preventDefault()}
        onDrop={e=>{e.preventDefault();move(e.dataTransfer.getData("application/x-frayo-page"),pages.indexOf(p))}}
        onClick={()=>{ask("");open(p.id)}}>
        <span>{p.pinned?"★ ":""}{p.title||"未命名"}<small>{home===p.id?"首页 · ":""}{pageLabel(p)}{isDraft(p)?" · 草稿":p.archived?" · 归档":p.nav===false?" · 不导航":""}</small></span>
      </button>)}
    </nav>
    <div className="ce-row">
      <button disabled={!index} onClick={()=>move(page.id,index-1)}>上移</button>
      <button disabled={index===pages.length-1} onClick={()=>move(page.id,index+1)}>下移</button>
      <button onClick={()=>add(copyPage(page))}>复制页面</button>
    </div>
    <label>页面标题<input value={page.title} onChange={e=>update({title:e.target.value})}/></label>
    <label>网址短名<input aria-invalid={invalidSlug} value={page.slug} onChange={e=>update({slug:e.target.value.trim()})}/></label>
    {invalidSlug&&<small role="alert">请用不重复的文字、数字、横线或下划线。</small>}
    <label className="check"><input type="checkbox" checked={page.nav!==false} onChange={e=>update({nav:e.target.checked})}/>在导航中显示</label>
    <label className="check"><input type="checkbox" checked={!draft} disabled={(!draft&&currentHome)||(!!draft&&invalid)}
      onChange={e=>update({draft:!e.target.checked,published:page.mode==="Blog"?e.target.checked:page.published})}/>纳入发布版本</label>
    <small>{draft?"草稿只供预览，不会随版本导出。":"已选入待发布范围，尚未上传。"}隐藏导航不会限制访问。</small>
    <button disabled={currentHome||invalid} onClick={()=>update({draft:false,published:page.mode==="Blog"?true:page.published},{home:page.id})}>
      {currentHome?"当前首页":draft?"纳入发布并设为首页":"设为首页"}</button>
    {page.mode==="Blog"&&<>
      {artwork("文章封面",page.cover,cover=>update({cover}))}
      <label>作者<input value={page.author??""} onChange={e=>update({author:e.target.value})}/></label>
      <label>显示日期<input type="date" value={page.date?.slice(0,10)??""} onChange={e=>update({date:e.target.value})}/></label>
      <label>分类<input value={page.category??""} onChange={e=>update({category:e.target.value})}/></label>
      <label>标签（逗号分隔）<input value={page.tags?.join("，")??""} onChange={e=>update({tags:e.target.value.split(/[,，]/)})}/></label>
      <label className="check"><input type="checkbox" checked={!!page.pinned} onChange={e=>update({pinned:e.target.checked})}/>置顶</label>
      <label className="check"><input type="checkbox" checked={!!page.archived} onChange={e=>update({archived:e.target.checked})}/>归档（仍可阅读）</label>
    </>}
    <details><summary>搜索摘要</summary>
      <label>SEO 标题<input value={page.seoTitle??""} placeholder={page.title} onChange={e=>update({seoTitle:e.target.value})}/></label>
      <label>SEO 描述<textarea value={page.description??""} onChange={e=>update({description:e.target.value})}/></label>
    </details>
    {!removable?<small>{currentHome?"指定其他首页后才能删除本页。":"请先解除其他页面对本页的引用。"}</small>:
      confirm===page.id?<div role="alert">移除「{page.title}」及其内容？保留原片和网站素材。
        <div className="ce-row"><button onClick={()=>ask("")}>取消</button><button onClick={remove}>确认删除</button></div>
      </div>:<button onClick={()=>ask(page.id)}>删除页面</button>}
  </div>
}
