import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

// Load the production DOM builders without initializing a privileged session.
class Node {
  constructor(tag,value=""){this.tag=tag;this.value=value;this.attrs={};this.children=[]}
  addEventListener(){}
  setAttribute(name,value){this.attrs[name]=value}
  append(n){this.children.push(n)}
  text(){return this.value+this.children.map(c=>c.text()).join("")}
  all(tag){return [...(this.tag===tag?[this]:[]),...this.children.flatMap(c=>c.all(tag))]}
}
const read=f=>readFileSync(new URL("../../admin-web/"+f,import.meta.url),"utf8");
const app=read("app.js");
const fn=app.slice(app.indexOf("function creativeReview("),app.indexOf("async function details("));
const document={createElement:tag=>new Node(tag),createTextNode:s=>new Node("#text",s)};
const review=runInNewContext(read("core.js").replaceAll("export ","")+"\n"+fn+"\ncreativeReview",{Node,document});
const path="/sites/s/galleries/g/releases/r";
const src="/api/v1/admin"+path+"/media/one/thumbnail";
function fixture(){
  const text={type:"text",text:"金属灰",marks:[{type:"link",attrs:{href:"https://example.org/inspect"}}]};
  const rich={type:"doc",content:[{type:"table",content:[{type:"tableRow",content:[{type:"tableCell",content:[{type:"paragraph",content:[text]}]}]}]}]};
  const blocks=[{kind:"heading",text:"第一段"},{kind:"photos",shots:[{id:"one",caption:"试样"}]},
    {kind:"text",rich},{kind:"quote",text:"<script>不执行</script>"},{kind:"photos",shots:[{id:"missing"}]}];
  return {creative:{title:"测试",media:[{id:"one",src:"https://example.org/not-authorized"}],
    pages:[{title:"页面甲",template:"Darkroom",slug:"a",blocks},{title:"页面乙",slug:"b",blocks:[]}]},
    items:[{id:"one",name:"照片",renditions:{thumbnail:{verified:true,url:src}}}]};
}
test("ordered review uses text nodes, renders tables and cannot load author addresses",()=>{
  const output=review(fixture(),path);
  assert.match(output.text(),/页面甲.*第一段.*试样.*金属灰.*<script>不执行<\/script>.*预览不可用.*页面乙/);
  assert.equal(output.all("td")[0].text().startsWith("金属灰"),true);
  assert.equal(output.all("script").length,0);assert.equal(output.all("a").length,0);
  assert.deepEqual(output.all("img").map(i=>i.attrs["data-preview"]),[src]);
});
test("no content after withdrawal or omitted payload, no unverified or foreign media",()=>{
  assert.equal(review({withdrawn:true,...fixture()},path),null);
  assert.equal(review({creative:null},path),null);
  for(const part of [{verified:false,url:src},{verified:true,url:null},{verified:true,url:"https://example.org/"}]){
    const r=fixture();r.items[0].renditions.thumbnail=part;
    assert.equal(review(r,path).all("img").length,0);
  }
  assert.equal(review(fixture(),path+"2").all("img").length,0);
});
