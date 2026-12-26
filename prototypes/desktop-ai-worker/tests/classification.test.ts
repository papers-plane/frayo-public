import test from "node:test";
import assert from "node:assert/strict";
import { album, sharedAlbum, type Photo } from "../ui/studio/model.ts";
import { appendToAlbum, decide, emptyRules, evaluate, rowFor, sameView, similarKeys, toggle, type Suggestions } from "../ui/studio/classification.ts";

const source = {...album("library","source"),roots:[1]};
const photo = (sha:string):Photo=> ({sha,rootId:1,path:sha+".jpg",width:3000,height:2000,bytes:2e6,
  cameraModel:"A7",capturedAt:"2026-07-20",latitude:null,longitude:null,imported:0});
const data:Suggestions={version:"test",items:{}};
for (const [i,tags] of [["模型摄影","暗色背景"],["模型摄影","暗色背景","制作过程"],["手办","暗色背景"]].entries())
  data.items[String(i)]={tags,scores:{模型摄影:0.12}};
const photos=[0,1,2,3].map(i=>photo(String(i)));
const rows=photos.map((p,i)=>rowFor(p,source,{},data,i===0?2:1,false));
const rules={include:["模型摄影","横构图","暗色背景"],exclude:["制作过程"]};

test("deduplicated inclusive facets, OR within dimension, AND across, explicit NOT and unknown",()=>{
  const r=evaluate(rows,rules);
  assert.deepEqual(r.result,[photos[0]]);
  assert.equal(r.paths,2);
  assert.equal(r.counts.get("手办"),1);
  assert.equal(r.counts.get("制作过程"),1);
  const any=toggle(rules,"手办","include");
  assert.deepEqual(evaluate(rows,any).result,[photos[0],photos[2]]);
  assert.equal(evaluate(rows,{...any,all:true}).result.length,0);
  assert.equal(evaluate(rows,{include:[],exclude:["制作过程"]}).result.length,2);
  assert.equal(evaluate(rows,emptyRules).paths,5);
});
test("date, metadata, numeric boundaries and missing data",()=>{
  assert.equal(evaluate(rows,{...rules,from:"2026-07-20",to:"2026-07-20",camera:"a7",minMB:"2",maxWidth:"3000"}).result.length,1);
  assert.equal(evaluate(rows,{...rules,from:"2026-07-21"}).result.length,0);
  assert.equal(evaluate(rows,{...rules,maxMB:"1"}).result.length,0);
  const p=rowFor({...photos[0],bytes:null},source,{},data,1,false);
  assert.equal(evaluate([p],{...rules,minMB:"0"}).result.length,0);
});
test("batch review overrides repeated predictions without mutating history and restores suggestions",()=>{
  const rejected=decide({},photos,"模型摄影","reject");
  const kept=decide(rejected,photos,"手办","include");
  const restored=decide(kept,photos,"模型摄影","restore");
  assert.deepEqual(rejected["0"].include,[]);
  for(const p of photos) {
    const row=rowFor(p,source,JSON.parse(JSON.stringify(kept)),data,1,false);
    assert.ok(row.tags.has("手办")&&!row.tags.has("模型摄影"));
  }
  assert.ok(rowFor(photos[0],source,restored,data,1,false).tags.has("模型摄影"));
});
test("smart snapshot recomputes; shared picks preserve order and reject cross-library writes",()=>{
  const target=sharedAlbum("topic","topic","",source,[photos[0]]);
  const saved=JSON.parse(JSON.stringify({rules,members:evaluate(rows,rules).result.map(p=>p.sha)}));
  const modified=decide({},[photos[2]],"模型摄影","include");
  assert.equal(evaluate(photos.map(p=>rowFor(p,source,modified,data,1,false)),saved.rules).result.length,2);
  assert.deepEqual(saved.members,["0"]);
  const updated=appendToAlbum(source,target,[photos[0],photos[2]]);
  assert.deepEqual(updated.order,["0","2"]);
  assert.deepEqual(target.order,["0"]);
  assert.throws(()=>appendToAlbum(source,album("foreign","x"),photos));
});
test("similarity deduplicates overlapping matches and uses full 64-bit Hamming distance",()=>{
  const hits=similarKeys(["0000000000000000","00000000000000ff","00000000000000fe","ffffffffffffffff"].map((perceptualV1,i)=>({...photos[i],perceptualV1})));
  assert.deepEqual([...hits],["0","1","2"]);
});
test("5000 synthetic items: repeated filtering plus dynamic counts",()=>{
  const samples=Array.from({length:5000},(_,i)=>({...rows[i%4],p:photo("test-"+i)}));
  const times:number[]=[];
  for(let i=0;i<60;i++){
    const start=performance.now();
    const r=evaluate(samples,i%2?rules:emptyRules);
    times.push(performance.now()-start);
    assert.equal(r.result.length,i%2?1250:5000);
  }
  console.log("5000 items filter+counts P95 ms",times.sort((x,y)=>x-y)[56].toFixed(3));
});

test("saved smart views survive sorted JSON keys and equivalent selection order",()=>{
  const v={filter:"全部",query:"",sort:"评分",stars:"",rules};
  const recovered={rules:{exclude:rules.exclude, include:[...rules.include].reverse()}, stars:"",sort:"评分",filter:"全部",query:""};
  assert.equal(sameView(v,recovered),true);
  assert.equal(sameView(v,{...recovered,filter:"精选"}),false);
});
