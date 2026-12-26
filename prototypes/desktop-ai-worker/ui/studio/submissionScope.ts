import type {Site} from "../creative/types.ts";

type Snapshot = Omit<Site,"media"> & {media:{id:string;alt:string}[]};

// Never send media referenced only by excluded pages.
export function submissionScope(site:Snapshot, omit:readonly string[]):Snapshot {
  const home=site.home??site.pages[0]?.id;
  const pages=site.pages.filter(p=>p.id===home||!omit.includes(p.id));
  const used=new Set([site.logo,site.cover]);
  for(const page of pages){
    used.add(page.cover);
    for(const block of page.blocks) for(const shot of block.shots??[]) used.add(shot.id);
  }
  return {...site,pages,media:site.media.filter(m=>used.has(m.id))};
}
