import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {launchBrowser} from './gallery_browser_harness.mjs';

const themes=JSON.parse(execFileSync(process.env.FRAYO_TEST_PYTHON||'python',['-c',
  'from api.theme_catalog import DEFINITIONS; import json; print(json.dumps(DEFINITIONS))']));
const site='00000000-0000-4000-8000-000000000001';
const gallery='00000000-0000-4000-8000-000000000002';
const path='/sites/'+site+'/galleries/'+gallery;
const output=process.env.FRAYO_CREATIVE_SCREENSHOTS;
await mkdir(output,{recursive:true});
const browser=await launchBrowser();
const items=Array.from({length:6},(_,i)=>({id:'00000000-0000-4000-8000-00000000010'+i,
  caption:'Model study '+(i+1),tags:[],focus:50,
  renditions:Object.fromEntries(['full','display','thumbnail'].map(role=>[role,{url:'/media/m'+i+'.jpg',width:1440,height:960}]))}));
try {
 for(const definition of themes){
  const cover={src:items[0].renditions.display,alt:items[0].caption};
  const record={id:gallery,name:'造型研究',description:'局部、结构与轮廓',revision:1,audience:'public',cover,
    page:{coverPhotoId:items[0].id,templateId:definition.config.layouts[0],columns:3,gap:14},
    firstPage:{items,next:null,revision:1},publicationTheme:{definition,chapters:[{title:'结构',text:'模型与光线',
      layout:definition.config.layouts[0],coverId:null,itemIds:items.map(p=>p.id)}]}};
  for(const width of [1280,390]){
   const page=await browser.newPage({viewport:{width,height:900}});
   const errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   page.setDefaultTimeout(6000);
   await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    const p=url.pathname;
    if(url.origin!=='http://127.0.0.1')return route.abort();
    if(/^\/media\/m[0-5]\.jpg$/.test(p))return route.fulfill({path:'../desktop-ai-worker/public/creative/'+p.split('/').pop()});
    if(p==='/api/v1/visitor/session')return route.fulfill({status:401,json:{}});
    if(p==='/api/v1/visitor/sites/'+site)return route.fulfill({json:{id:site,name:'Studio',modules:[]}});
    if(p==='/api/v1/visitor'+path)return route.fulfill({json:record});
    const detail=items.find(i=>p==='/api/v1/visitor'+path+'/items/'+i.id);
    if(detail)return route.fulfill({json:detail});
    if(/^\/gallery\/assets\/[\w.-]+$/.test(p))return route.fulfill({path:'visitor-web/dist'+p.slice(8)});
    return route.fulfill({contentType:'text/html',body:await readFile('visitor-web/dist/index.html')});
   });
   await page.goto('http://127.0.0.1/gallery'+path);
   const root=page.locator('[data-publication-theme="'+definition.id+'"]');
   await root.locator('img').first().evaluate(i=>i.decode());
   await root.locator('.series-index a').first().click();
   await page.waitForURL(/#publication-chapter-0$/);
   const photo=root.locator('a[href*="/photos/"]').first();
   const tiles=root.locator(".thumbnail-frame");
   for(let n=0;n<await tiles.count();n++){
     const tile=tiles.nth(n);
     await tile.scrollIntoViewIfNeeded();
     await tile.locator(".thumbnail-ready").waitFor();
   }
   await page.waitForFunction(()=>Array.from(document.querySelectorAll(".thumbnail-frame img")).every(i=>getComputedStyle(i).opacity==="1"));
   await photo.scrollIntoViewIfNeeded();
   await root.locator('img').evaluateAll(imgs=>Promise.all(imgs.map(i=>{i.loading='eager';return i.decode()})));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
   await page.screenshot({path:join(output,definition.id+'-'+definition.apiMajor+'-'+width+'.jpg'),fullPage:true,quality:85});
   await photo.click();
   await page.locator('.detail-source').first().evaluate(i=>i.decode());
   assert.deepEqual(errors,[]);
   console.log('PASS',definition.id,definition.version,width);
   await page.close();
  }
 }
}finally{await browser.close()}
