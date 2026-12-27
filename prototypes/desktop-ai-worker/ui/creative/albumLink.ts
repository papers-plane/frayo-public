import { displayed, type Album, type Photo } from "../studio/model.ts";
import { visibleStory } from "../studio/story.ts";
import { uid, type Block, type Media, type Page, type Site } from "./types.ts";

// Stable album identity, independent of display name, paths and pick count.
export const albumSiteId = (album: Album) => "album-" + album.id;
export const mediaId = (sha: string) => "photo-" + sha;
export function selectedKeys(album: Album) {
  const picks = new Set(album.picks);
  return [...new Set(displayed(album).filter(k => picks.has(k) && album.edits[k]?.flag !== "排除"))];
}

export function selectionDelta(album: Album, site: Site) {
  const page = site.pages.find(p => p.id === albumSiteId(album));
  const shown = new Set(page?.blocks.flatMap(b => b.shots?.map(s => s.id) ?? []));
  const current = selectedKeys(album);
  const known = new Set(site.albumSelection ?? current.filter(k => shown.has(mediaId(k))));
  const now = new Set(current);
  return {
    page, current,
    added: current.filter(k => !known.has(k)),
    insert: current.filter(k => !known.has(k) && !shown.has(mediaId(k))),
    removed: [...known].filter(k => !now.has(k)),
  };
}

function group(a: Album, keys: string[]): Block {
  return {
    id: uid(), version: 1, kind: "photos",
    layout: a.layout === "Story" ? "Full Width" : a.layout,
    style: { gap: a.gap, columns: a.columns }, mobile: { columns: 2 },
    shots: keys.map(k => ({
      id: mediaId(k), caption: a.edits[k]?.caption, style: { y: a.edits[k]?.focus },
    })),
  };
}

export function composeAlbum(a: Album, media: Media[]): Site {
  const keys = selectedKeys(a);
  if (!keys.length) throw Error("还没有可展示的精选照片。请返回选片，选择照片并按 P。");
  const story = a.layout === "Story" || !!a.storyChapters?.length;
  const blocks: Block[] = [];
  if (story) {
    const chapters = visibleStory({ ...a, order: keys }, new Map(keys.map(k => [k, a.refs[k]] as [string,Photo])));
    for (const c of chapters) {
      blocks.push({ kind: "chapter", id: uid(), version: 1, text: c.title });
      if (c.text) blocks.push({ kind: "text", id: uid(), version: 1, text: c.text });
      blocks.push(group(a,c.keys));
    }
  } else blocks.push(group(a, keys));
  const id = albumSiteId(a);
  const page: Page = {
    id, mode: story ? "Story" : "Gallery", title: a.title, description: a.description, slug: "album",
    template: story ? "Photo Journal" : a.layout === "Editorial" ? "Editorial Magazine" : "Modern Portfolio",
    blocks, cover: mediaId(keys.includes(a.cover) ? a.cover : keys[0]),
  };
  return { id, version: 1, title: a.title, home: id, pages: [page], media, albumSelection: keys };
}

export function insertAdded(site: Site, album: Album, media: Media[], position: number): Site {
  const { page, insert, current } = selectionDelta(album, site);
  if (!page || position < 0 || position > page.blocks.length) throw Error("请重新选择插入位置");
  const merged = new Map([...media, ...site.media].map(m => [m.id,m]));
  if (insert.some(k => !merged.has(mediaId(k)))) throw Error("未能读取全部新增照片，原编排保持不变");
  const blocks = [...page.blocks];
  if (insert.length) blocks.splice(position,0,group(album,insert));
  return {
    ...site, albumSelection: current, media: [...merged.values()],
    pages: site.pages.map(p => p === page ? { ...p, blocks } : p),
  };
}

// Fork only the selected page and the media it references. Do not copy bindings or history.
export function copyAlbumPage(source: Site, page: Page, target: Site): Site {
  if (source.id === target.id || !source.pages.includes(page)) throw Error("请选择另一个网站");
  const id = uid();
  const media = [...target.media];
  const ids = new Map<string,string>();
  function copy(old: string) {
    if (ids.has(old)) return ids.get(old)!;
    const m = source.media.find(item => item.id === old);
    if (!m) throw Error("页面有不可用的照片，目标网站未改变");
    const same = media.find(item => item.id === old);
    const key = same && same.src !== m.src ? uid() : old;
    if (!same || key !== old) media.push({ ...m, id: key });
    ids.set(old,key);
    return key;
  }
  const next = structuredClone(page);
  next.id = id;
  next.slug = "album-" + id;
  next.draft = true;
  next.nav = false;
  next.published = false;
  if (next.cover) next.cover = copy(next.cover);
  for (const block of next.blocks) {
    block.id = uid();
    if (block.target && block.target !== page.id) throw Error("请先移除对其他页面的引用，再添加到网站。");
    if (block.target) block.target = id;
    for (const shot of block.shots ?? []) shot.id = copy(shot.id);
  }
  return { ...target, media, pages: [...target.pages, next] };
}
