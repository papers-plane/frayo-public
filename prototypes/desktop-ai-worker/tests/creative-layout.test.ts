import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { layouts } from "../ui/creative/types.ts";

test("creative photo layouts retain references and device overrides",async()=>{
  const server=await createServer({server:{middlewareMode:true,hmr:false},optimizeDeps:{noDiscovery:true}});
  try {
    const {templates,PhotoLayout}=await server.ssrLoadModule("/ui/creative/Layout.tsx");
    assert.equal(Object.keys(templates).length,10);
    for(const theme of Object.values(templates) as {layout: typeof layouts[number]}[]) assert.ok(layouts.includes(theme.layout));
    const media=Array.from({length:9},(_,i)=>({id:String(i),width:240+i*100,height:500,src:"/creative/"+i+".jpg",alt:"image "+i}));
    const shots=media.map(({id})=>({id,caption:"<check>",mobile:{hidden:id==="2",x:17,ratio:"3/2",fit:"contain"}}));
    const before=JSON.stringify(shots);
    function render(layout:string,device:string,kind="photos"){
      return renderToStaticMarkup(createElement(PhotoLayout,{block:{layout,kind,shots},media,device}));
    }
    for(const layout of layouts) {
      const html=render(layout,"desktop");
      assert.equal(html.match(/<img /g)?.length,9,layout);
      assert.ok(html.includes("&lt;check&gt;"));
      const phone=render(layout,"mobile");
      assert.equal(phone.match(/<img /g)?.length,8);
      assert.ok(!phone.includes("2.jpg"));
      assert.match(phone,/object-position:17% 50%/);
      assert.match(phone,/object-fit:contain/);
      assert.match(phone,/aspect-ratio:1.5/);
    }
    assert.match(render("Grid","tablet","compare"),/type="range"/);
    assert.equal(JSON.stringify(shots),before);
  } finally {await server.close()}
});
