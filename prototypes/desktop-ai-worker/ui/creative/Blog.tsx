import {Fragment,Slice} from "@tiptap/pm/model";
import { useEffect, useMemo, useState, createElement, type ReactNode } from "react";
import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { TextStyle, Color } from "@tiptap/extension-text-style";
import { Highlight } from "@tiptap/extension-highlight";
import { Markdown } from "@tiptap/markdown";
import { type Page, type Block, type Site, type EditorProps } from "./types";
import "./blog.css";

export const templates=["Minimal Blog","Editorial Blog","Photo Journal","Technical Tutorial"];
export function safeLink(value:unknown):value is string {
  if(typeof value!=="string" || !/^https:\/\//i.test(value) || /[\s\\]/.test(value)) return false;
  try {const url=new URL(value);return !url.username && !url.password;} catch{return false;}
}
const extensions=[
  StarterKit.configure({heading:{levels:[1,2,3,4]},link:{autolink:false,linkOnPaste:false,openOnClick:false,isAllowedUri:safeLink}}),
  TextStyle,Color,Highlight,TableKit,Markdown
];
const schema=getSchema(extensions);
const plain=(text:string):JSONContent=>({type:"doc",content:text.split("\n").map(line=>({
  type:"paragraph",content:line?[{type:"text",text:line}]:[]
}))});

// Never pass original attributes or HTML to the live editor or the read-only view.
export function cleanRich(raw:object, fallback:string):JSONContent {
  let remaining=30000;
  function node(n:JSONContent,depth:number):JSONContent {
    if(--remaining<0 || depth>32 || !n.type || !Object.hasOwn(schema.nodes,n.type)) throw Error();
    const out:JSONContent={type:n.type};
    if(n.type==="text"){
      if(typeof n.text!=="string") throw Error();
      out.text=n.text;
      out.marks=[];
      for(const mark of n.marks??[]){
        const {type,attrs}=mark;
        if(["bold","italic","underline","strike","highlight","code"].includes(type)) out.marks.push({type});
        if(type==="link" && safeLink(attrs?.href)) out.marks.push({type,attrs:{href:attrs.href}});
        if(type==="textStyle" && typeof attrs?.color==="string" && /^#[\da-f]{6}$/i.test(attrs.color))
          out.marks.push({type,attrs:{color:attrs.color}});
      }
    }
    if(n.type==="heading") out.attrs={level:[1,2,3,4].includes(n.attrs?.level)?n.attrs!.level:4};
    if(n.content) out.content=n.content.map(c=>node(c,depth+1));
    return out;
  }
  try {
    const doc=node(raw,0);
    if(doc.type!=="doc") throw Error();
    schema.nodeFromJSON(doc).check();
    return doc;
  } catch {return plain(fallback);}
}

function readNode(n:JSONContent,key:number):ReactNode {
  if(n.type==="text"){
    let child:ReactNode=n.text;
    for(const m of n.marks??[]){
      if(m.type==="link") child=<a href={m.attrs?.href} target="_blank" rel="noopener noreferrer">{child}</a>;
      else if(m.type==="textStyle") child=<span style={{color:m.attrs?.color}}>{child}</span>;
      else child=createElement(({bold:"strong",italic:"em",underline:"u",strike:"s",code:"code",highlight:"mark"} as Record<string,string>)[m.type],null,child);
    }
    return <span key={key}>{child}</span>;
  }
  const children=n.content?.map(readNode);
  if(n.type==="table") return <table key={key}><tbody>{children}</tbody></table>;
  if(n.type==="hardBreak") return <br key={key}/>;
  if(n.type==="horizontalRule") return <hr key={key}/>;
  const tag=n.type==="heading"?"h"+n.attrs?.level:({
    blockquote:"blockquote",paragraph:"p",bulletList:"ul",orderedList:"ol",listItem:"li",
    codeBlock:"pre",tableRow:"tr",tableCell:"td",tableHeader:"th"
  } as Record<string,string>)[n.type!] || "div";
  return createElement(tag,{key},children);
}
type RichProps={block:Block;edit?:(b:Block)=>void};
export function Rich({block,edit}:RichProps) {
  const value=useMemo(()=>block.rich?cleanRich(block.rich,block.text??""):plain(block.text??""),[block.rich,block.text]);
  if(!edit) return <div className="cs-prose">{value.content?.map(readNode)}</div>;
  return <Author key={block.id} value={value} block={block} edit={edit}/>;
}

function Author({block,edit,value}:RichProps & {value:JSONContent}){
  const [link,url]=useState("");
  const [md,markdown]=useState("");
  const [notice,tell]=useState("");
  const editor=useEditor({
    extensions,content:value,injectCSS:false,
    editorProps:{
      attributes:{"aria-label":"正文编辑",role:"textbox"},
      transformPastedHTML:()=>"",
      // Keep plain clipboard text even when a browser supplies HTML as well.
      handlePaste:(view,event)=>{
        const text=event.clipboardData?.getData("text/plain");
        if(!text)return true;
        const lines=text.replace(/\r\n?/g,"\n").split("\n");
        if(lines.length===1)view.dispatch(view.state.tr.insertText(text).scrollIntoView());
        else {
          const nodes=lines.map(line=>view.state.schema.nodes.paragraph.create(null,line?view.state.schema.text(line):undefined));
          const tr=view.state.tr;
          tr.replaceSelection(new Slice(Fragment.fromArray(nodes),1,1));
          view.dispatch(tr.scrollIntoView());
        }
        return true;
      },
      handleDOMEvents:{drop:(_,e)=>{e.preventDefault();return true;}},
    },
    onUpdate({editor:e}){edit?.({...block,rich:e.getJSON(),text:e.getText({blockSeparator:"\n"})});}
  });
  useEffect(()=>{
    if(editor && !editor.isDestroyed && !editor.view.composing && !editor.state.doc.eq(editor.schema.nodeFromJSON(value)))
      editor.commands.setContent(value,{emitUpdate:false});
  },[editor,value]);
  useEffect(()=>{
    if(editor && !editor.isDestroyed && editor.isEmpty)editor.commands.focus("start",{scrollIntoView:false});
  },[editor]);
  if(!editor)return <p>准备正文编辑…</p>;
  const chain=()=>editor.chain().focus();
  const buttons:[string,()=>boolean][]=[
    ["正文",()=>chain().setParagraph().run()],
    ...([1,2,3,4] as const).map(level=>["H"+level,()=>chain().toggleHeading({level}).run()] as [string,()=>boolean]),
    ["加粗",()=>chain().toggleBold().run()],["斜体",()=>chain().toggleItalic().run()],
    ["下划线",()=>chain().toggleUnderline().run()],["删除线",()=>chain().toggleStrike().run()],
    ["高亮",()=>chain().toggleHighlight().run()],["引用",()=>chain().toggleBlockquote().run()],
    ["有序列表",()=>chain().toggleOrderedList().run()],["无序列表",()=>chain().toggleBulletList().run()],
    ["分隔线",()=>chain().setHorizontalRule().run()],["行内代码",()=>chain().toggleCode().run()],
    ["代码块",()=>chain().toggleCodeBlock().run()],["插表",()=>chain().insertTable({rows:3,cols:3}).run()],
    ["加行",()=>chain().addRowAfter().run()],["加列",()=>chain().addColumnAfter().run()],
    ["删行",()=>chain().deleteRow().run()],["删列",()=>chain().deleteColumn().run()],["删表",()=>chain().deleteTable().run()]
  ];
  return <div className="cs-prose cs-writing" onKeyDown={e=>e.stopPropagation()} onClick={e=>e.stopPropagation()}>
    <div className="cs-tools" role="group" aria-label="文本格式">
      {buttons.map(([name,run])=><button key={name} type="button" onMouseDown={e=>e.preventDefault()} onClick={run}>{name}</button>)}
      <label>字色<input type="color" onChange={e=>chain().setColor(e.target.value).run()}/></label>
      <button onClick={()=>chain().unsetColor().run()}>默认色</button>
    </div>
    <EditorContent editor={editor}/>
    <details><summary>链接和 Markdown</summary>
      <div className="cs-tools">
        <input type="url" aria-label="链接地址" placeholder="选中文字后输入 https://…" value={link} onChange={e=>url(e.target.value)}/>
        <button disabled={!safeLink(link)} onClick={()=>chain().setLink({href:link}).run()}>应用链接</button>
        <button onClick={()=>chain().unsetLink().run()}>解除链接</button>
      </div>
      <textarea aria-label="Markdown 内容" rows={5} value={md} onChange={e=>markdown(e.target.value)} maxLength={200000}/>
      <div className="cs-tools">
        <button onClick={()=>{markdown(editor.getMarkdown());tell("已导出本段，可复制保存。");}}>导出 Markdown</button>
        <button disabled={!md.trim()} onClick={()=>{
          try {
            const doc=editor.markdown!.parse(md.replaceAll("<","&lt;"));
            chain().insertContent(cleanRich(doc,md)).run(); tell("已插入正文，图片请通过图库添加。");
          } catch {tell("无法读取这段 Markdown，请检查格式。");}
        }}>在光标处导入</button>
        <small role="status">{notice}</small>
      </div>
    </details>
  </div>;
}

type Management=Pick<EditorProps,"site"|"page"|"change"|"open">;
export {PageManager} from "./PageManager";
const xml=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
export function rss(site:Site){
  const items=site.pages.filter(p=>p.mode==="Blog" && p.published && !p.draft).map(p=>
    "<item><title>"+xml(p.title)+"</title><guid isPermaLink=\"false\">"+xml(site.id+"/"+p.id)+
    "</guid><description>"+xml(p.description??"")+"</description>"+
    (p.date && Number.isFinite(Date.parse(p.date))?"<pubDate>"+new Date(p.date).toUTCString()+"</pubDate>":"")+"</item>");
  return '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>'+xml(site.title)+
    '</title><description>'+xml(site.title)+'</description><link>http://127.0.0.1/</link>'+items.join("")+'</channel></rss>';
}

export function BlogIndex({site,page,open}:Pick<Management,"site"|"open">&{page?:Page}) {
  const [archived,archive]=useState(false);
  const [category,filter]=useState("");
  const posts=site.pages.filter(p=>p.mode==="Blog" && !p.draft).sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||(b.date??"").localeCompare(a.date??""));
  const current=posts.findIndex(p=>p.id===page?.id);
  const related=page?.mode==="Blog"?posts.filter(p=>p.id!==page.id&&!p.archived&&((page.category&&page.category===p.category)||page.tags?.some(t=>!!t&&p.tags?.includes(t)))).slice(0,3):[];
  const list=posts.filter(p=>!!p.archived===archived && (!category || p.category===category));
  if(!posts.length)return page?.blogIndex?<p>暂无文章。将博客文章纳入发布版本后会出现在这里。</p>:null;
  return <section className="cs-posts" aria-label="文章目录">
    {related.length>0&&<nav className="cs-tools" aria-label="相关文章"><strong>相关文章</strong>{related.map(p=><button key={p.id} onClick={()=>open(p.id)}>{p.title}</button>)}</nav>}
    {current>=0 && <nav className="cs-tools">
      {posts[current-1]&&<button onClick={()=>open(posts[current-1].id)}>上一篇 · {posts[current-1].title}</button>}
      {posts[current+1]&&<button onClick={()=>open(posts[current+1].id)}>下一篇 · {posts[current+1].title}</button>}
    </nav>}
    <div className="cs-tools">
      <button aria-pressed={!archived} onClick={()=>archive(false)}>文章</button>
      <button aria-pressed={archived} onClick={()=>archive(true)}>归档</button>
      <select aria-label="按文章分类" value={category} onChange={e=>filter(e.target.value)}>
        <option value="">全部分类</option>
        {[...new Set(posts.map(p=>p.category).filter(Boolean))].map(c=><option key={c}>{c}</option>)}
      </select>
    </div>
    {!list.length&&<p>此处暂时没有文章。</p>}
    {list.map(p=>{
      const media=site.media.find(m=>m.id===p.cover);
      return <button className="cs-post" key={p.id} data-design={p.template} onClick={()=>open(p.id)}>
        {media && (media.src.startsWith("/api/v1/visitor/") || /^\/creative\/[\w-]+\.(?:jpeg|jpg|png|webp|avif)$/i.test(media.src) || /^(data:image\/(?:jpeg|jpg|png|webp|avif|svg\+xml);|blob:)/i.test(media.src)) &&
          <img loading="lazy" src={media.src.replace(/^\/creative\//,"./creative/")} alt={media.alt}/>}
        <span>
          <small>{!p.published?"草稿 · ":""}{p.pinned?"置顶 · ":""}{p.category} {p.date} {p.author}</small>
          <strong>{p.title}</strong>
          {p.description && <span>{p.description}</span>}
          <small>{p.tags?.filter(Boolean).map(t=>"#"+t).join(" ")}</small>
        </span>
      </button>;
    })}
    {posts.some(p=>p.published)&&<details><summary>RSS · 本地摘要</summary><textarea readOnly aria-label="RSS XML" value={rss(site)}/></details>}
  </section>;
}
