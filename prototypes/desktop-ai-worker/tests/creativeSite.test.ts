import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
import {renderToStaticMarkup} from "react-dom/server";
import {createElement} from "react";
import type {Page} from "../ui/creative/types.ts";

test("website copies preserve media identity and cannot remove linked or home pages",async()=>{
  const vite=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true}});
  try {
    const {newPage,copyPage,canRemove}=await vite.ssrLoadModule("/ui/creative/PageManager.tsx");
    const {Rich,rss}=await vite.ssrLoadModule("/ui/creative/Blog.tsx");
    const home:Page=newPage("空白页"),post:Page=newPage("博客文章"),index:Page=newPage("博客列表");
    assert.equal(home.blocks.length,0);
    assert.equal(post.draft,true);
    assert.equal(index.blogIndex,true);
    assert.equal(index.mode,"Gallery");
    const lines=Array.from({length:450},(_,i)=>"第"+i+"段，试拍表面的半光效果，调整白平衡和阴影。".repeat(3));
    const text=lines.join("\n");
    post.blocks[0].text=text;
    post.blocks[0].rich={type:"doc",content:lines.map(t=>({type:"paragraph",content:[{type:"text",text:t}]}))};
    post.blocks.push({id:"img",version:1,kind:"photos",shots:[{id:"m1",style:{x:20}}]});
    const clone:Page=copyPage(post);
    assert.notEqual(clone.id,post.id);
    assert.notEqual(clone.slug,post.slug);
    assert.notEqual(clone.blocks[0].id,post.blocks[0].id);
    clone.blocks[1].shots![0].style!.x=80;
    assert.equal(post.blocks[1].shots![0].style!.x,20);
    assert.equal(clone.blocks[1].shots![0].id,"m1");
    assert.equal(clone.nav,false);
    const site={version:1,id:"site",home:home.id,title:"测试",pages:[home,post,index,clone]};
    assert.equal(canRemove(site,home.id),false);
    assert.equal(canRemove(site,post.id),true);
    index.blocks.push({id:"link",version:1,kind:"related",target:post.id});
    assert.equal(canRemove(site,post.id),false);
    assert.equal(canRemove(site,clone.id),true);
    post.published=true;
    assert.ok(!rss(site).includes(post.id));
    const restored=JSON.parse(JSON.stringify(clone));
    const html=renderToStaticMarkup(createElement(Rich,{block:restored.blocks[0]}));
    assert.equal(html.replace(/<[^>]+>/g,""),lines.join(""));
  } finally {await vite.close()}
});
