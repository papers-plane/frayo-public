import assert from "node:assert/strict";
import {mkdir,readFile} from "node:fs/promises";
import {join} from "node:path";
import {launchBrowser} from "./gallery_browser_harness.mjs";

const [, ,port,site,gallery]=process.argv;
assert.match(port,/^\d+$/);
const origin="http://127.0.0.1:"+port;
const output=process.env.FRAYO_CREATIVE_SCREENSHOTS;
await mkdir(output,{recursive:true});
const browser=await launchBrowser();
try {
  for (const width of [1280,390]) {
    const page=await browser.newPage({viewport:{width,height:900}});
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("response",r=>{if(r.status()>=400 && !(r.status()===401 && r.url()===origin+"/api/v1/visitor/session")) errors.push(r.status());});
    await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await page.goto(origin+"/gallery/sites/"+site+"/galleries/"+gallery);
    await page.getByText("浏览完整网站 →").click();
    await page.locator(".paper4 img").first().evaluate(img=>img.decode());
    if(process.env.FRAYO_QA_CREATIVE_SITE){
      const {pages}=JSON.parse((await readFile(process.env.FRAYO_QA_CREATIVE_SITE,"utf8")).replace(/^\uFEFF/,""));
      assert.equal(pages.length,6);
      for (const [i,{title:name,mode,nav}] of pages.entries()){
        if(mode==="Blog" && nav===false){
          const index=pages.find(p=>p.blogIndex);
          assert.ok(index);
          await page.locator(".mast4").getByText(index.title,{exact:true}).first().click();
          await page.locator(".cs-post").filter({hasText:name}).first().click();
        }
        else await page.locator(".mast4").getByText(name,{exact:true}).first().click();
        await page.getByRole("heading",{name,level:1,exact:true}).first().waitFor();
        await page.locator(".paper4 img").evaluateAll(imgs=>Promise.all(imgs.map(img=>{img.loading="eager";return img.decode()})));
        await page.screenshot({path:join(output,"studio-"+i+"-"+width+".jpg"),quality:85,fullPage:true});
      }
      assert.deepEqual(errors,[]);
      await page.close();
      continue;
    }
    await page.screenshot({path:join(output,"server-gallery-"+width+".png"),fullPage:true});
    await page.locator(".mast4").getByText("模型手记").first().click();
    await page.locator("table").getByText("参数").waitFor();
    await page.screenshot({path:join(output,"server-blog-"+width+".png"),fullPage:true});
    assert.deepEqual(errors,[]);
    await page.close();
  }
} finally { await browser.close(); }
