import { useRef, useState } from "react";
import { catalogId, scope, type Album, type Photo } from "../studio/model";
import { loadPhotoPage, type PhotoCursor } from "../photoPages";
import { albumSiteId, composeAlbum, insertAdded, mediaId, selectedKeys, selectionDelta } from "./albumLink";
import { rendition } from "./importStory";
import { load, store } from "./store";
import type { Media, Site } from "./types";
import "./picker.css";

async function collect(album: Album, keys: string[], existing: Media[]) {
  const have = new Set(existing.map(m => m.id));
  const needed = new Set(keys.filter(k => !have.has(mediaId(k))));
  if (!needed.size) return [];
  const library = catalogId(album);
  const photos: Photo[] = [];
  let cursor: PhotoCursor | null = null;
  do {
    const batch = await loadPhotoPage(library, cursor);
    if (batch.reset) throw Error("图库正在变化，请等扫描完成后重试");
    for (const p of batch.photos as Photo[]) if (needed.has(p.sha)) photos.push(p);
    cursor = batch.nextCursor;
  } while (cursor);
  const indexed = scope(album, photos);
  const result: Media[] = [];
  for (const key of needed) {
    const p = indexed.get(key);
    if (p?.sha !== key || p.missing) throw Error("精选来源离线。请连接原目录并重新扫描，已有编排仍可查看。");
    try {
      result.push(await rendition(library, p));
    } catch {
      throw Error("暂时无法读取精选照片。请检查原目录和预览图后重试，已有编排未改动。");
    }
  }
  return result;
}

export async function prepareAlbum(album: Album): Promise<string> {
  const id = albumSiteId(album);
  if ((await load(id)).draft) return id;
  const site = composeAlbum(album, await collect(album, selectedKeys(album), []));
  await store(site, 0);
  return id;
}

type Props = { album: Album; site: Site; change: (s: Site) => void };
export function AlbumChanges({ album, site, change }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [at, setAt] = useState("end");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [images, setImages] = useState<Media[]>([]);
  const { page, current, added, insert, removed } = selectionDelta(album, site);
  if (site.id !== albumSiteId(album)) return null;
  if (!page) return <div className="cs4-pop">原编排页已移除，当前内容已保留。可从历史版本恢复。</div>;
  const hint = current.some(k => album.edits[k]?.wide) || album.storyChapters?.some(c => c.cover);
  if (!added.length && !removed.length) return hint ?
    <details><summary>旧版编排兼容提示</summary>跨栏与章节封面可能显示不同，原影集仍保留这些设置。</details> : null;

  async function review() {
    modal.current?.showModal();
    wait(true); fail(""); setImages([]); setAt("end");
    try {
      setImages(await collect(album, insert, site.media));
    } catch (e) {
      fail(String(e));
    } finally { wait(false); }
  }
  const previews = new Map([...site.media, ...images].map(m => [m.id, m]));
  return <>
    <button type="button" onClick={review} disabled={busy}>
      精选变化 · 新增 {added.length} · 移出 {removed.length}
    </button>
    <dialog className="cs-picker" ref={modal} aria-label="查看精选变化">
      <fieldset>
        <div className="pick-row"><h2>{album.title} · 精选变化</h2>
          <button onClick={()=>modal.current?.close()}>稍后处理</button>
        </div>
        <p>移出精选的照片仍保留在编排中。新增照片只在你确认后加入，已在页面中的不会重复添加。</p>
        <div className="pick-grid">
          {[...added,...removed].map((k,i) => {
            const src = previews.get(mediaId(k))?.src;
            return <div key={k}>
              {src ? <img alt="" src={src} style={{ width:"100%", maxHeight:110, objectFit:"contain" }}/> : <small>暂无预览</small>}
              <div>{i < added.length ? (insert.includes(k) ? "新增" : "已在页面") : "移出精选"} · {i+1}</div>
            </div>;
          })}
        </div>
        {busy && <span role="status">正在准备新增照片…</span>}
        {error && <div role="alert">{error}</div>}
        <div className="pick-row">
          <button onClick={() => { change({ ...site, albumSelection:current }); modal.current?.close(); }}>保留原编排并确认</button>
          {!!insert.length && <>
            <select aria-label="插入位置" value={at} onChange={e=>setAt(e.target.value)}>
              <option value="end">页面末尾</option>
              {page.blocks.map((b,i)=><option value={i} key={b.id}>第 {i+1} 个区块之前</option>)}
            </select>
            <button className="primary" disabled={busy||!!error} onClick={()=>{
              const next = insertAdded(site,album,images,at==="end" ? page.blocks.length : Number(at));
              change(next); modal.current?.close();
            }}>加入 {insert.length} 张新增照片</button>
          </>}
        </div>
      </fieldset>
    </dialog>
  </>;
}
