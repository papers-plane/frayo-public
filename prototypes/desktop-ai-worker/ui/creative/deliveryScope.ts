import type {Page,Site} from "./types";
import {publishable,referenced} from "./store.ts";

export function included(page:Page){
  return !page.draft && (page.mode!=="Blog" || !!page.published);
}

// A local draft preview may show the current article, never unrelated drafts.
export function previewScope(site:Site,current?:string){
  if(!current)return publishable(site);
  const pages=site.pages.filter(p=>p.id===current||included(p));
  if(!pages.some(p=>p.id===current))throw Error("找不到当前页面，请重新选择。");
  const home=pages.some(p=>p.id===site.home)?site.home:pages[0].id;
  return {...referenced({...site,pages,home}),previewPage:current};
}

export function withScope(site:Site,ids:ReadonlySet<string>):Site{
  return {...site,pages:site.pages.map(p=>{
    const yes=ids.has(p.id);
    if(included(p)===yes)return p;
    return {...p,draft:!yes,...(p.mode==="Blog"?{published:yes}:{})};
  })};
}
