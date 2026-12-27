import test from "node:test";
import assert from "node:assert/strict";
import {included,previewScope,withScope} from "../ui/creative/deliveryScope.ts";
import {publishable} from "../ui/creative/store.ts";
import type {Page,Site} from "../ui/creative/types.ts";

function fixture(){
  function page(id:string,draft:boolean):Page{
    return {id,title:id,slug:id,draft,mode:draft?"Blog":"Gallery",template:"Minimal Portfolio",
      blocks:[{id:id+"block",version:1,kind:"photos",shots:[{id:id+"pic",caption:id,mobile:{x:20}}]}]};
  }
  const pages=[page("home",false),page("new",true),page("private",true)];
  return {id:"my",version:1,title:"本机",home:"home",pages,albumSelection:["secret"],
    media:pages.map((p,i)=>({id:p.id+"pic",src:"/creative/m"+i+".jpg",width:1280,height:960,alt:p.id}))} satisfies Site & {albumSelection:string[]};
}
test("page preview targets draft and excludes other draft and unused media",()=>{
  const s=fixture();
  const copy=previewScope(s,"new");
  assert.equal("previewPage" in copy&&copy.previewPage,"new");
  assert.deepEqual(copy.media.map(m=>m.id),["homepic","newpic"]);
  assert(!JSON.stringify(copy).includes("secret"));
  assert(!JSON.stringify(copy).includes("private"));
  assert.deepEqual(previewScope(s),publishable(s));
  assert.throws(()=>previewScope(s,"missing"));
});
test("explicit export inclusion preserves original draft flags, snapshot and crops",()=>{
  const s=fixture(),frozen=publishable(s);
  const edited=withScope(s,new Set(["home","new"]));
  assert.deepEqual(edited.pages.map(included),[true,true,false]);
  const exported=publishable(edited);
  assert.deepEqual(exported.pages.map(p=>p.id),["home","new"]);
  assert(!("albumSelection" in exported));
  assert.equal(exported.pages[1].blocks[0].shots?.[0].mobile?.x,20);
  assert.equal(s.pages[1].draft,true);
  assert.deepEqual(frozen,publishable(s));
  assert.throws(()=>publishable(withScope(s,new Set(["new"]))));
});
