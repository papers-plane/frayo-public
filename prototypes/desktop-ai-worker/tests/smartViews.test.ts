import test from "node:test";
import assert from "node:assert/strict";
import { album, scope, type Photo } from "../ui/studio/model.ts";
import { copyInventory } from "../ui/studio/curation.ts";
import { gridWindow } from "../ui/studio/grid.ts";
import { emptyRules, evaluate, rowFor, similarKeys, storeSmart, type SmartAlbum, type Suggestions } from "../ui/studio/classification.ts";

const a={...album("qa","qa"),roots:[1]};
function sample(n:number){
  let seed=234;
  const half=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0).toString(16).padStart(8,"0"));
  return Array.from({length:n},(_,i):Photo=>({sha:i.toString(16).padStart(64,"0"),rootId:1,path:i+".jpg",width:3000,height:2000,bytes:2e6,
    perceptualV1:half()+half(),cameraModel:"A7",capturedAt:"2026-07-20",latitude:null,longitude:null,imported:0}));
}
test("banded similarity equals exhaustive search at and around radius 8",()=>{
  const photos=sample(160);
  for(let i=0;i<80;i++){
    const mask=[0x1001800c06003001n,0xffn,0x1ffn,0n,0x8000000000000001n][i%5];
    photos[i+80].perceptualV1=(BigInt("0x"+photos[i].perceptualV1)^mask).toString(16).padStart(16,"0");
  }
  const oracle=new Set<string>();
  for(const x of photos) for(const y of photos)
    if(x!==y && (BigInt("0x"+x.perceptualV1)^BigInt("0x"+y.perceptualV1)).toString(2).replaceAll("0","").length<=8) oracle.add(x.sha);
  assert.deepEqual(similarKeys(photos),oracle);
});
test("smart view rename, copy, order, member exclusion and foreign edits",()=>{
  const raw=sample(2);
  const rows=raw.map(p=>rowFor(p,a,{}, {version:"1",items:{}},1,false));
  const v:SmartAlbum={name:"旧",library:"qa",members:[],version:1,view:{query:"",filter:"全部",stars:"",sort:"评分",rules:emptyRules}};
  const copy=storeSmart([v],{...v,name:"新",pinned:true});
  assert.equal(copy[0].name,"新");
  assert.throws(()=>storeSmart(copy,v));
  assert.throws(()=>storeSmart(copy,{...v,library:"foreign"},v));
  const changed=storeSmart(copy,{...v,name:"改名"},v);
  assert.equal(changed[1].name,"改名");
  assert.equal(v.name,"旧");
  assert.deepEqual(evaluate(rows,{...emptyRules,omit:[raw[0].sha]}).result,[raw[1]]);
});
test("synthetic catalog through virtual window, plus independent similarity",()=>{
  for(const n of [1000,5000,10000]){
    const raw=sample(n);
    const data:Suggestions={version:"test",items:{}};
    for(const [i,p] of raw.entries()) data.items[p.sha]={tags:i%2?["模型摄影","暗色背景"]:["模型摄影","制作过程"],scores:{模型摄影:0.12}};
    const duration:number[]=[], sim:number[]=[];
    for(let i=0;i<20;i++){
      const start=performance.now();
      const items=[...scope(a,raw).values()];
      const copies=copyInventory(a,raw,[{id:1,path:"fixture"}]);
      const rows=items.map(p=>rowFor(p,a,{},data,1,false));
      const result=evaluate(rows,{include:["模型摄影","暗色背景","横构图"],exclude:["制作过程"]});
      result.result.sort((x,y)=>x.path.localeCompare(y.path));
      const grid=gridWindow(result.result.length,218,960,650,i*300);
      duration.push(performance.now()-start);
      assert.equal(result.result.length,n/2);
      assert.equal(copies.paths,n);
      assert.ok(grid.end>grid.start);
      if(i<5){
        const s=performance.now();
        similarKeys(raw);
        sim.push(performance.now()-s);
      }
    }
    duration.sort((x,y)=>x-y);sim.sort((x,y)=>x-y);
    console.log("C-bench",n,...[duration[9],duration[18],sim[2],sim[4]].map(t=>t.toFixed(2)));
  }
});
