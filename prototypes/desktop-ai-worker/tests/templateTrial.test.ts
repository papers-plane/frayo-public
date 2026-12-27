import test from "node:test";
import assert from "node:assert/strict";
import {tryTemplate,templateName} from "../ui/creative/templateTrial.ts";
import type {Page} from "../ui/creative/types.ts";
const page:Page={id:"a",title:"摄影",slug:"abc",mode:"Gallery",template:"Darkroom",mobile:{margin:22},blocks:[
  {version:1,id:"1",kind:"photos",layout:"Grid",shots:[{id:"x",caption:"橙色",style:{x:77},mobile:{y:31}},{id:"y"}]},
  {version:1,id:"2",kind:"text",rich:{type:"doc",content:[]},text:"文字"},
  {version:1,id:"3",kind:"photos",layout:"Editorial",text:"图文",shots:[{id:"x"},{id:"y"}]},
  {version:1,id:"4",kind:"photos",layout:"Full Width",shots:[{id:"x"}]},
  {version:1,id:"5",kind:"compare",shots:[{id:"x"},{id:"y"}]},
]};
test("template changes are page-local, reversible and preserve every crop, text, comparison and device override",()=>{
 const before=structuredClone(page);
 const preset={template:"Minimal Portfolio"};
 for(const mode of ["keep","simple","groups"] as const){
   const next=tryTemplate(page,preset,"Justified",mode);
   assert.equal(next.template,preset.template);
   assert.deepEqual(page,before);
   assert.deepEqual(next.mobile,before.mobile);
   assert.deepEqual(next.blocks[0].shots,before.blocks[0].shots);
   assert.deepEqual(next.blocks.map(b=>b.layout),[mode==="keep"?"Grid":"Justified",undefined,"Editorial",mode==="groups"?"Justified":"Full Width",undefined]);
   assert.deepEqual(next.blocks.slice(1,3),before.blocks.slice(1,3));
   assert.deepEqual(next.blocks[4],before.blocks[4]);
 }
 assert.equal(templateName("Minimal Portfolio"),"极简作品集");
 assert.equal(templateName("legacy"),"legacy");
});
