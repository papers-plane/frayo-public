import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
import type {Page,Site} from "../ui/creative/types.ts";

test("reuse references preserve page order and isolate editorial choices",async()=>{
 const vite=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true}});
 try{
  const {pagePhotos,reuse}=await vite.ssrLoadModule("/ui/creative/ReusePhotos.tsx");
  const source:Page={title:"来源",id:"src",mode:"Gallery",slug:"source",template:"Darkroom",cover:"a",blocks:[
    {kind:"photos",version:1,id:"hero",shots:[{id:"b",caption:"题图",style:{x:25},mobile:{ratio:"1/1"}}],style:{ratio:"16/9"}},
    {kind:"photos",version:1,id:"detail",shots:[{id:"a"},{id:"b"},{id:"c",style:{hidden:true}}]},
    {kind:"photos",version:1,id:"hidden",shots:[{id:"d"}],style:{hidden:true}}
  ]};
  const target:Page={title:"文章",id:"post",mode:"Blog",slug:"post",template:"Minimal Blog",blocks:[]};
  const site:Site={id:"s",version:1,title:"网站",pages:[source,target],media:["a","b","c","d"].map(id=>({id,src:"/creative/m0.jpg",width:1440,height:960,alt:id}))};
  const ids=pagePhotos(source);
  assert.deepEqual(ids,["b","a"]);
  const after:Site=reuse(site,target,ids,true);
  assert.equal(after.media,site.media);
  assert.equal(after.pages[0],source);
  assert.equal(target.blocks.length,0);
  const compare=after.pages[1].blocks[0];
  assert.equal(compare.kind,"compare");
  assert.deepEqual(compare.shots,[{id:"b"},{id:"a"}]);
  compare.shots![0].caption="正文";
  assert.equal(source.blocks[0].shots![0].caption,"题图");
  assert.equal(reuse(site,target,["a","missing"],true),site);
  assert.equal(reuse(site,target,["a","a"],true),site);
  assert.equal(reuse(site,target,[],false),site);
  const subset:Site=reuse(site,target,["a","b","missing","a"],false);
  assert.equal(subset.pages[1].blocks[0].layout,"Full Width");
  assert.deepEqual(subset.pages[1].blocks[0].shots,[{id:"a"},{id:"b"}]);
 }finally{await vite.close()}
});
