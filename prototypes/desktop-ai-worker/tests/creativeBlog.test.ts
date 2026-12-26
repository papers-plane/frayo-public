import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";

test("local article, untrusted draft, Markdown and feed rendering",async()=>{
  const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true},logLevel:"error"});
  try {
    const {Rich,BlogIndex,cleanRich,safeLink,rss}=await server.ssrLoadModule("/ui/creative/Blog.tsx");
    assert.equal(safeLink("https://example.org/"),true);
    for(const href of ["javascript:alert(1)","data:text/html,x","//invalid","https://user:pass@example.org/","file:///x"])assert.equal(safeLink(href),false);
    const render=(rich:object,text="")=>renderToStaticMarkup(createElement(Rich,{block:{id:"a",kind:"text",version:1,rich,text}}));
    assert.match(render({type:"script"},"<script>"),/&lt;script&gt;/);
    const rich={type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"正文",marks:[{type:"link",attrs:{href:"javascript:void(0)"}},{type:"textStyle",attrs:{color:"url(https://example.org)"}}]}]}]};
    assert.doesNotMatch(render(rich),/javascript:|url\(|href=/);
    const md=new MarkdownManager({extensions:[StarterKit,TableKit]});
    const doc=cleanRich(md.parse("## 标题\n\n**测试**\n\n| 参数 | 数值 |\n|---|---|\n| 焦距 | 35 |"),"");
    const markup=render(doc);
    assert.match(markup,/<h2>/);
    assert.match(markup,/<table>/);
    assert.match(markup,/<strong>/);
    assert.match(md.serialize(doc),/## 标题/);
    const site={id:"s",title:"Test & title",media:[{id:"m",alt:"合成",src:"/creative/m0.jpg"}],pages:["Minimal Blog","Editorial Blog","Technical Tutorial","Photo Journal Blog"].map((template,i)=>({id:String(i),title:template,cover:"m",template,mode:"Blog",published:i!==1}))};
    assert.match(rss(site),/Test &amp; title/);
    assert.doesNotMatch(rss(site),/Editorial Blog/);
    const index=renderToStaticMarkup(createElement(BlogIndex,{site,page:site.pages[2],open:()=>{}}));
    for(const p of site.pages) assert.ok(index.includes('data-design="'+p.title+'"'));
    assert.match(index,/creative\/m0\.jpg/);assert.match(index,/上一篇/);
    assert.match(index,/下一篇/);
  } finally {await server.close();}
});
