import test from "node:test";
import assert from "node:assert/strict";
import { submissionScope } from "../ui/studio/submissionScope.ts";

test("website scope preserves frozen home, shared photos and branding without excluded media",()=>{
 const page=(id:string,cover:string)=>({id,cover,template:"Grid",mode:"Gallery" as const,title:id,slug:id,blocks:[{id:"s",version:1 as const,kind:"photos" as const,shots:[{id:"shared"}]}]});
 const s={home:"a",logo:"brand",version:1 as const,title:"T",id:"X",pages:[page("a","show"),page("b","private")],media:["shared","brand","show","private"].map(id=>({id,alt:id}))};
 const r=submissionScope(s,["a","b"]);
 assert.deepEqual(r.pages,[s.pages[0]]);
 assert.deepEqual(r.media,s.media.slice(0,3));
 assert.equal(s.media.length,4);
 assert.deepEqual(submissionScope(s,[]),s);
});
