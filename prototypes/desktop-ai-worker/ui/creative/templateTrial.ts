import type {Page,Layout,Block,Style} from "./types";

export type Preset=Pick<Page,"template"|"style"|"mobile"|"tablet">&{layout?:Layout};
const titles:Record<string,string>={
  "Minimal Portfolio":"极简作品集","Editorial Magazine":"杂志摄影",
  Darkroom:"深色摄影","Modern Portfolio":"瀑布流作品集",
  "Photo Journal":"摄影故事","Model Showcase":"模型专题",
  "Minimal Blog":"极简文章","Editorial Blog":"双栏文章",
  "Photo Journal Blog":"图文日志","Technical Tutorial":"制作教程"
};
export const templateName=(id:string)=>Object.hasOwn(titles,id)?titles[id]:id;
export const simpleGroup=(b:Block)=>b.kind==="photos"&&!b.rich&&!b.text&&
  (b.shots?.length??0)>1&&(!b.layout||["Masonry","Justified","Grid","Aspect Grid","Magazine","Mosaic","Mixed"].includes(b.layout));

// Recompute on the latest page, including any edits made while a trial is open.
// Preserve shot-level crops and independent device overrides on every path.
export function tryTemplate(page:Page,preset:Preset,layout:Layout|undefined,mode:"simple"|"keep"|"groups"):Page{
  const style=(key:"style"|"tablet"|"mobile"):Style|undefined=>preset[key]??page[key];
  return {...page,template:preset.template,style:style("style"),tablet:style("tablet"),mobile:style("mobile"),
    blocks:page.blocks.map(b=>{
      if(!layout||mode==="keep"||b.kind!=="photos"||b.text||b.rich)return b;
      return mode==="groups"||simpleGroup(b)?{...b,layout}:b;
    })};
}
