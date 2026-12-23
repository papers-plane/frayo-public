import { useMemo, useState } from "react";
import { adoptTopic, albumSuggestions, captureSuggestions, chooseCopy, effectiveMetadata, type Suggestion } from "./curation.ts";
import { catalogId, locationKey, type Album, type Photo } from "./model.ts";
import { Picture } from "./catalog.tsx";
import { StatusMessage } from "./ui.tsx";

const tabs = ["完全重复", "可能的连拍", "影集建议"] as const;
const PAGE = 12;
const number = new Intl.NumberFormat("zh-CN");
type Props = {
  album: Album;
  duplicates: Photo[][];
  photos: Photo[];
  sources: { id: number; path: string }[];
  ready: boolean;
  save: (album: Album, message: string) => void;
  compare: (photos: Photo[]) => void;
  createTopic: (title: string, members: Photo[], cover: string) => Promise<void>;
  canCreate: boolean;
};

export function Curation({ album, duplicates, photos, sources, ready, save, compare, createTopic, canCreate }: Props) {
  const [tab, selectTab] = useState<(typeof tabs)[number]>("完全重复");
  const [active, select] = useState("");
  const [page, setPage] = useState(0);
  const burst = useMemo(() => captureSuggestions(photos, album.confirmedMetadata), [photos, album.confirmedMetadata]);
  const topics = useMemo(() => albumSuggestions(album, photos), [album, photos]);
  const bySha = useMemo(() => new Map(photos.map((p) => [p.sha, p])), [photos]);
  const copies: Suggestion[] = duplicates.map((photos) => ({ id: photos[0].sha, title: "", photos }));
  for (const [sha, representative] of Object.entries(album.duplicateRepresentatives ?? {})) {
    if (!copies.some((group) => group.id === sha))
      copies.push({ id: sha, title: "", photos: [bySha.get(sha) ?? representative] });
  }
  const bursts = burst.filter(({ id }) => album.captureGroups?.[id] === undefined);
  for (const [id, saved] of Object.entries(album.captureGroups ?? {})) {
    if (!saved) continue;
    const members = saved.members.flatMap((sha) => bySha.get(sha) ?? []);
    bursts.unshift({ id, title: members[0]?.capturedAt?.replace("T", " ") || "已确认的连拍组", photos: members });
  }
  const entries = tab === "完全重复" ? copies : tab === "可能的连拍" ? bursts : topics;
  const group = entries.find((g) => g.id === active);
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(entries.length / PAGE) - 1));
  function update(b: Album, message: string) {
    if (b === album) return;
    save(b, message);
    select("");
  }
  return (
    <section className="sheet curation" aria-label="智能整理">
      <div className="seg row" aria-label="整理建议类型">
        {tabs.map((value) => (
          <button key={value} aria-pressed={tab === value} onClick={() => {
            selectTab(value);
            select("");
            setPage(0);
          }}>{value}</button>
        ))}
      </div>
      <p>{
        tab === "完全重复" ? "文件内容完全相同才会归入重复组，选片时每组显示为一件作品。你可以比较文件路径并为当前影集选择代表。"
          : tab === "可能的连拍" ? "同目录、相同相机信息、两秒内拍摄且画面接近。确认后保留组关系，所有作品仍可单独选片。"
            : "按拍摄日、周末、月份、相机、活动、GPS 网格或你的标签整理专题。所选照片可加入当前工作稿或建立独立影集。"
      }</p>
      {tab === "完全重复" && <p>仅在你保存后记录代表路径。可撤销或恢复默认代表，磁盘上的文件会保留。裁剪、旋转、精修和题材相近的作品请用「查看相似作品」。</p>}
      {tab === "影集建议" && !!Object.keys(album.ignoredTopics ?? {}).length
        && <button onClick={() => update({ ...album, ignoredTopics: {} }, "已恢复忽略的影集建议")}>恢复忽略的建议</button>}
      {!ready ? <p role="status">正在读取已入库的照片，或等待来源扫描完成。</p> : group ? (
        <>
          <button onClick={() => select("")}>← 返回建议列表</button>
          <CurationGroup key={tab + group.id} {...{ album, sources, group, tab, compare, createTopic, canCreate }} save={update} />
        </>
      ) : !entries.length ? (
        <p className="empty">当前影集没有匹配的建议。</p>
      ) : (
        <>
          <div className="row">
            {entries.slice(pageIndex * PAGE, (pageIndex + 1) * PAGE).map((entry) => {
              const first = entry.photos[0];
              return <button key={entry.id} onClick={() => select(entry.id)}>
                {entry.title || first?.path.split(/[\\/]/).pop()} · {entry.photos.length} {tab === "完全重复" ? "个文件路径" : "张"}
                {tab === "完全重复" && album.duplicateRepresentatives?.[entry.id] ? " · 已整理" : ""}
                {tab === "可能的连拍" && album.captureGroups?.[entry.id] ? " · 已确认" : ""}
              </button>;
            })}
          </div>
          <Pager count={entries.length} page={pageIndex} change={setPage} />
        </>
      )}
    </section>
  );
}

function Pager({ count, page, change }: { count: number; page: number; change: (page: number) => void }) {
  const pages = Math.ceil(count / PAGE);
  if (pages <= 1) return null;
  return <div className="row" aria-label="分页">
    <button disabled={!page} onClick={() => change(page - 1)}>上一页</button>
    <span>第 {page + 1} / {pages} 页</span>
    <button disabled={page + 1 >= pages} onClick={() => change(page + 1)}>下一页</button>
  </div>;
}

function CurationGroup({ album, sources, group, tab, save, compare, createTopic, canCreate }: {
  album: Album; sources: Props["sources"]; group: Suggestion; tab: (typeof tabs)[number];
  save: Props["save"]; compare: Props["compare"];
  createTopic: Props["createTopic"]; canCreate: boolean;
}) {
  const exact = tab === "完全重复";
  const burst = tab === "可能的连拍";
  const saved = album.captureGroups?.[group.id];
  const initial = album.duplicateRepresentatives?.[group.id];
  const key = (p: Photo) => exact ? locationKey(p) : p.sha;
  const [representative, pick] = useState(initial ? locationKey(initial) : saved?.representative || "");
  const [unchecked, change] = useState(new Set<string>());
  const [comparison, markComparison] = useState<string[]>([]);
  const [page, setPage] = useState(0);
  const [topicTitle, setTopicTitle] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState("");
  const checked = group.photos.filter((p) => !unchecked.has(p.sha) && !p.missing);
  const selected = group.photos.find((p) => key(p) === representative && !p.missing);
  const comparisons = group.photos.filter((p) => comparison.includes(key(p)));
  const showing = group.photos.slice(page * PAGE, (page + 1) * PAGE);
  const compared = exact && comparisons.length > 1 ? comparisons : [];
  const catalog = catalogId(album);
  async function create() {
    if (!topicTitle?.trim() || !checked.length || creating || !canCreate) return;
    setCreating(true);
    setFailure("");
    try {
      await createTopic(topicTitle.trim(), checked, selected && checked.includes(selected) ? selected.sha : checked[0].sha);
    } catch (e) {
      setFailure(String(e));
    } finally {
      setCreating(false);
    }
  }
  function saveBurst(dismiss = false) {
    save({
      ...album,
      captureGroups: {
        ...album.captureGroups,
        [group.id]: dismiss ? null : { representative: selected!.sha, members: checked.map((p) => p.sha) },
      },
    }, dismiss ? "已取消连拍分组建议" : "已保存连拍组");
  }
  return <>
    {group.reason && <p>{group.reason}</p>}
    {compared.length > 1 && <div className="viewer curation-compare" aria-label="文件对比">
      {compared.map((p) => <figure key={key(p)}>
        <Picture library={catalog} p={p} size={1280} />
        <figcaption>
          {p.path}
          <br />{sources.find(({ id }) => id === p.rootId)?.path ?? "来源不可用"}
          <br />{p.bytes == null ? "大小未知" : number.format(p.bytes) + " 字节"}
          {" · "}{p.width && p.height ? p.width + " × " + p.height : "尺寸未知"}
        </figcaption>
      </figure>)}
    </div>}
    <div className="curation-photos">
      {showing.map((p) => {
        const id = key(p);
        const source = sources.find(({ id }) => id === p.rootId);
        const { time, day, cameraMake, cameraModel } = effectiveMetadata(p, exact ? undefined : album.confirmedMetadata?.[p.sha]);
        return <article className="tile" key={id}>
          <div className="frame"><Picture library={catalog} p={p} size={256} /></div>
          <div className="curation-summary">
            <strong title={p.path}>{p.path}</strong>
            <small>{source?.path ?? "来源不可用"}</small>
            <small>{time?.replace("T", " ") || day || "无拍摄时间"}{p.bytes == null ? "" : " · " + number.format(p.bytes) + " 字节"}</small>
            {exact && (cameraMake || cameraModel) && <small>{[cameraMake, cameraModel].filter(Boolean).join(" ")}</small>}
            {!exact && !burst && album.confirmedMetadata?.[p.sha]
              && <small>由你确认 · {Object.values(album.confirmedMetadata[p.sha]).filter(Boolean).join(" · ")}</small>}
            {p.missing && <small>文件暂不可用</small>}
            {exact && initial && <small>{locationKey(initial) === id ? "当前代表文件" : "同内容的其他路径"}</small>}
            {!exact && <label className="check">
              <input type="checkbox" checked={!unchecked.has(p.sha) && !p.missing} disabled={p.missing || creating} onChange={(e) => {
                const next = new Set(unchecked);
                if (e.target.checked) next.delete(p.sha);
                else next.add(p.sha);
                change(next);
              }} />{burst ? "属于此连拍组" : "加入精选"}
            </label>}
            <button aria-pressed={representative === id} disabled={p.missing || creating || (!exact && unchecked.has(p.sha))}
              onClick={() => pick(id)}>{exact || burst ? "选为代表" : "选为封面"}</button>
            <button aria-pressed={comparison.includes(id)}
              disabled={p.missing || (!comparison.includes(id) && comparison.length >= (exact ? 2 : 4))}
              onClick={() => markComparison((old) => old.includes(id) ? old.filter((k) => k !== id) : [...old, id])}>
              加入对比
            </button>
          </div>
        </article>;
      })}
    </div>
    <Pager count={group.photos.length} page={page} change={setPage} />
    <div className="row">
      {exact ? <>
        <button className="primary" disabled={!selected || group.photos.length < 2 || (initial && representative === locationKey(initial))}
          onClick={() => save(chooseCopy(album, group.photos, selected), "已保存此影集的代表路径")}>保存代表路径</button>
        {initial && <button onClick={() => save(chooseCopy(album, group.photos), "已恢复默认代表路径")}>恢复默认代表</button>}
      </> : <>
        <button disabled={comparisons.length < 2} onClick={() => compare(comparisons)}>打开大图对比</button>
        {burst ? <>
          <button className="primary" disabled={!selected || unchecked.has(selected.sha) || checked.length < 2}
            onClick={() => saveBurst()}>保存连拍组</button>
          <button onClick={() => saveBurst(true)}>{saved ? "取消分组" : "忽略建议"}</button>
        </> : <>
          <button className="primary" disabled={creating || (!checked.some((p) => album.edits[p.sha]?.flag !== "精选")
            && (!selected || unchecked.has(selected.sha) || album.cover === selected.sha))}
            onClick={() => {
              const next = adoptTopic(album, group, unchecked);
              const cover = selected && !unchecked.has(selected.sha) && next.order.includes(selected.sha)
                && !next.edits[selected.sha]?.hidden ? selected.sha : next.cover;
              save(cover === next.cover ? next : { ...next, cover }, "专题照片已加入此影集的精选工作稿");
            }}>加入影集工作稿</button>
          <button disabled={creating || topicTitle !== undefined || !checked.length || !canCreate}
            onClick={() => setTopicTitle(group.title.slice(0, 60))}>另建独立影集</button>
          <button disabled={creating} onClick={() => save({ ...album, ignoredTopics: { ...album.ignoredTopics, [group.id]: true } },
            "已忽略影集建议")}>忽略建议</button>
        </>}
      </>}
    </div>
    {topicTitle !== undefined && <form className="note" onSubmit={(event) => {
      event.preventDefault();
      void create();
    }}>
      <label>新影集名称 <input autoFocus value={topicTitle} maxLength={60} required disabled={creating}
        onChange={(event) => setTopicTitle(event.target.value)} /></label>
      <p>将保留所选 {checked.length} 张照片作为新影集的精选。未选择封面时使用第一张。</p>
      <StatusMessage message={failure || (creating ? "正在创建影集…" : "")} error={!!failure} />
      <div className="row">
        <button className="primary" disabled={creating || !canCreate || !topicTitle.trim() || !checked.length}>创建并继续编辑</button>
        <button type="button" disabled={creating} onClick={() => { setTopicTitle(undefined); setFailure(""); }}>取消创建</button>
      </div>
    </form>}
  </>;
}
