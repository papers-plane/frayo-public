import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
import {album,editPhotos,type Photo} from "../ui/studio/model.ts";
import type {Media,Site} from "../ui/creative/types.ts";

test("picker preserves curated order, reuses one derivative and keeps per-page crops isolated",async()=>{
 const vite=await createServer({configFile:false,server:{middlewareMode:true,watch:null,hmr:false},optimizeDeps:{noDiscovery:true}});
 try{
  const {selectedPhotos,insertMedia}=await vite.ssrLoadModule("/ui/creative/PhotoPicker.tsx");
  const raw=["a","b","c"].map((s,i)=>({sha:s.repeat(64),rootId:1,path:i+".jpg",width:1440,height:960} as Photo));
  let selected=editPhotos(album("library","QA"),raw,{flag:"精选"});
  selected=editPhotos(selected,[raw[1]],{hidden:true});
  selected.order.reverse();
  assert.deepEqual(selectedPhotos(selected).map((p:Photo)=>p.sha),[raw[2].sha,raw[0].sha]);
  const m:Media={id:"photo-"+raw[0].sha,src:"/creative/m0.jpg",alt:"QA",width:1440,height:960};
  const site:Site={title:"QA",id:"test",version:1,media:[],pages:["gallery","blog"].map((id,i)=>({
   id,slug:id,mode:i?"Blog":"Gallery",template:i?"Minimal Blog":"Darkroom",blocks:[],title:id
  }))};
  const first:Site=insertMedia(site,site.pages[0],[m],"banner",selected);
  const both:Site=insertMedia(first,first.pages[1],[{...m,src:"/creative/m1.jpg"}],"Full Width");
  assert.equal(site.media.length,0);
  assert.equal(both.media.length,1);
  assert.equal(both.media[0],m);
  const [banner,article]=both.pages.map(p=>p.blocks[0]);
  assert.equal(banner.style?.ratio,"16/9");assert.equal(article.style,undefined);
  banner.shots![0].caption="one";
  assert.equal(article.shots![0].caption,undefined);
  assert.notEqual(banner.id,article.id);
  const {referenced}=await vite.ssrLoadModule("/ui/creative/store.ts");
  const removed=referenced({...both,pages:both.pages.slice(1)});
  assert.deepEqual(removed.media,[m]);
  const assets:Site=insertMedia(site,site.pages[0],[m],"assets");
  assert.equal(assets.pages[0].blocks.length,0);
 }finally{await vite.close()}
});
