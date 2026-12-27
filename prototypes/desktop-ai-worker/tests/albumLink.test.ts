import test from "node:test";
import assert from "node:assert/strict";
import { album, editPhotos, type Photo } from "../ui/studio/model.ts";
import { albumSiteId, composeAlbum, copyAlbumPage, insertAdded, mediaId, selectedKeys, selectionDelta } from "../ui/creative/albumLink.ts";
import type { Site } from "../ui/creative/types.ts";
import { publishable, validate } from "../ui/creative/store.ts";

const photos = Array.from({length:516}, (_,i) => ({
  sha: (i+1).toString(16).padStart(64,"0"), rootId:1, path:i+".jpg", width:1440,height:960
} as Photo));
const media = photos.map((p,i)=>({id:mediaId(p.sha), alt:"QA",src:"/creative/m"+i%6+".jpg", width:1440,height:960}));
const base = editPhotos(album("source","机甲","肩甲展示"),photos.slice(0,12),{flag:"精选"});
base.order.reverse();
base.cover = base.order[4];
base.edits[base.order[0]] = {flag:"精选",caption:"肩甲",focus:78};

test("12 picks from 516 retain order, title, focus, captions and cover",()=>{
  for (const layout of ["Grid","Editorial","Masonry","Justified"] as const) {
    const s=validate(composeAlbum({...base,layout},media.slice(0,12)));
    const p=s.pages[0], b=p.blocks[0];
    assert.equal(s.id,albumSiteId({...base,title:"改名"}));
    assert.equal(p.cover,mediaId(base.cover));
    assert.equal(p.description,base.description);
    assert.equal(b.layout,layout);
    assert.deepEqual(b.shots!.map(x=>x.id),base.order.map(mediaId));
    assert.equal(b.shots![0].style?.y,78);
    assert.equal(b.shots![0].caption,"肩甲");
  }
  assert.throws(()=>composeAlbum(album("empty","empty"),[]));
});

test("legacy chapters, hidden picks and edited story order",()=>{
  const a=editPhotos(base,[photos[1]],{hidden:true});
  a.storyChapters=[{id:"ch",title:"细节",text:"喷涂",keys:a.picks.slice()}];
  const page=composeAlbum(a,media.slice(0,12)).pages[0];
  assert.equal(page.mode,"Story");
  assert.equal(page.blocks[0].text,"细节");
  assert.equal(page.blocks[1].text,"喷涂");
  assert.deepEqual(page.blocks[2].shots!.map(x=>x.id),a.picks.filter(k=>k!==photos[1].sha).map(mediaId));
});

test("3 added / 2 removed preserve existing content, no duplicates after reselect",()=>{
  const s=composeAlbum(base,media.slice(0,12));
  s.pages[0].blocks.push({id:"note",kind:"text",version:1,text:"保留正文"});
  const old=structuredClone(s);
  const a=editPhotos(editPhotos(base,photos.slice(0,2),{flag:"待处理"}),photos.slice(12,15),{flag:"精选"});
  const delta=selectionDelta(a,s);
  assert.equal(delta.added.length,3);
  assert.equal(delta.removed.length,2);
  assert.throws(()=>insertAdded(s,a,[],1));
  const result=validate(insertAdded(s,a,media.slice(12,15),1));
  assert.deepEqual(old,s);
  assert.deepEqual(result.pages[0].blocks.filter((_,i)=>i!==1),old.pages[0].blocks);
  assert.equal(result.pages[0].blocks[1].shots!.length,3);
  assert.deepEqual(result.albumSelection,selectedKeys(a));
  assert.equal(selectionDelta(a,result).added.length,0);
  const again=editPhotos(a,photos.slice(0,2),{flag:"精选"});
  assert.equal(selectionDelta(again,result).insert.length,0);
});

test("copy page to two independent websites, exclude draft and avoid conflicting media",()=>{
  const s=composeAlbum(base,media.slice(0,12));
  const target:Site={id:"website",title:"网站",version:1,media:[{...media[0],src:"/creative/m5.jpg"}],
    pages:[{id:"index",mode:"Gallery",title:"首页",template:"Darkroom",slug:"home",blocks:[]}]};
  const one=validate(copyAlbumPage(s,s.pages[0],target));
  const two=validate(copyAlbumPage(s,s.pages[0],{...target,id:"another"}));
  assert.equal(one.media.length,13);
  assert.equal(publishable(one).pages.length,1);
  assert.equal(one.pages[1].nav,false);
  assert.equal(one.albumSelection,undefined);
  one.pages[1].blocks[0].shots![0].style!.y=1;
  assert.equal(two.pages[1].blocks[0].shots![0].style!.y,78);
  assert.equal(s.pages[0].blocks[0].shots![0].style!.y,78);
  assert.equal(target.pages.length,1);
});
