import { DraftUpload } from "./DraftUpload.tsx";
import { draftTarget } from "./Connection.tsx";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { requestThumbnail } from "./galleryImages.ts";
import { PhotoInspector } from "./PhotoInspector.tsx";
import type { LibraryPhoto } from "./photoPages.ts";
import { SemanticPicks } from "./SemanticSearch.tsx";
import { reviewKey } from "./reviewKeys.ts";
import { folderName } from "./folders.ts";

export const reviewSpaces = {
  inbox: "待整理 Inbox",
  curated: "精选池",
  drafts: "发布草稿",
  picks: "AI 推荐",
  published: "已发布",
};
export type ReviewSpace = keyof typeof reviewSpaces;
interface Filter {
  space: ReviewSpace | "assets";
  root: number | null;
  since: string;
  until: string;
  topic: string;
  flag: string;
  minimum: number;
  favorites: boolean;
  pickStatus: string;
}
interface Item {
  sha: string;
  rootId: number;
  path: string;
  flag: string;
  stars: number;
  favorite: boolean;
  tags: string;
  topics: string;
  note: string;
  position: number;
  details: string;
}
type Cursor = [number, string] | null;
const flags: Record<string, string> = { unmarked: "未标记", keep: "保留", reject: "拒绝" };

function Tile({
  library,
  item,
  checked,
  toggle,
}: {
  library: string;
  item: Item;
  checked: boolean;
  toggle: () => void;
}) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    setUrl("");
    const request = requestThumbnail(library, item, setUrl, () => setUrl(""), 256, item.sha.toLowerCase());
    return () => request.cancel();
  }, [library, item.rootId, item.path, item.sha]);
  return (
    <button className="review-tile" aria-pressed={checked} onClick={toggle} title={item.path}>
      <span className="review-image">{url ? <img src={url} alt="" /> : "暂无缩略图"}</span>
      <strong>{folderName(item.path)}</strong>
      <small>
        {flags[item.flag]} · {item.stars} 星 {item.favorite && "♥"}
      </small>
      {JSON.parse(item.tags).length > 0 && <small>{(JSON.parse(item.tags) as string[]).join("、")}</small>}
      {item.topics && <small>{item.topics}</small>}
      {item.note && <small>{item.note}</small>}
      {item.details && <small>{item.details}</small>}
    </button>
  );
}

interface TaskState {
  busy: boolean;
  thumbnailRoot: number | null;
  thumbnails: Record<number, { status: string; generated: number } | undefined>;
}
export function ReviewDesk({
  library,
  space,
  roots,
  revision,
  tasks,
}: {
  tasks: TaskState;
  library: string;
  space: ReviewSpace;
  roots: { id: number; path: string }[];
  revision: string;
}) {
  const [filter, setFilter] = useState<Filter>({
    space,
    root: null,
    since: "",
    until: "",
    topic: "",
    flag: "",
    minimum: 0,
    favorites: false,
    pickStatus: space === "picks" ? "recommended" : "",
  });
  return (
    <section className="review-desk">
      <h2>{reviewSpaces[space]}</h2>
      {space==="picks" && <SemanticPicks library={library}/>}
      <div className="review-tools">
        {space === "inbox" && (
          <label>
            范围{" "}
            <select
              value={filter.space}
              onChange={(e) => setFilter({ ...filter, space: e.target.value as Filter["space"] })}
            >
              <option value="inbox">待整理</option>
              <option value="assets">全部内容（含历史照片）</option>
            </select>
          </label>
        )}
        <label>
          文件夹{" "}
          <select
            value={filter.root ?? ""}
            onChange={(e) => setFilter({ ...filter, root: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">所有来源</option>
            {roots.map((r) => (
              <option key={r.id} value={r.id}>
                {r.path}
              </option>
            ))}
          </select>
        </label>
        <label>
          拍摄自{" "}
          <input
            type="date"
            value={filter.since}
            max={filter.until}
            onChange={(e) => setFilter({ ...filter, since: e.target.value })}
          />
        </label>
        <label>
          至{" "}
          <input
            type="date"
            value={filter.until}
            min={filter.since}
            onChange={(e) => setFilter({ ...filter, until: e.target.value })}
          />
        </label>
        {space === "picks" && (
          <label>
            推荐状态{" "}
            <select
              value={filter.pickStatus}
              onChange={(e) => setFilter({ ...filter, pickStatus: e.target.value })}
            >
              <option value="recommended">待查看</option>
              <option value="later">稍后处理</option>
              <option value="dislike">不喜欢</option>
              <option value="ignored">已忽略</option>
            </select>
          </label>
        )}
        <label>
          审核标记{" "}
          <select value={filter.flag} onChange={(e) => setFilter({ ...filter, flag: e.target.value })}>
            <option value="">全部</option>
            {Object.entries(flags).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          最低星级{" "}
          <select
            value={filter.minimum}
            onChange={(e) => setFilter({ ...filter, minimum: Number(e.target.value) })}
          >
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={filter.favorites}
            onChange={(e) => setFilter({ ...filter, favorites: e.target.checked })}
          />{" "}
          仅收藏
        </label>
        {space === "curated" && (
          <label>
            筛选专题{" "}
            <input value={filter.topic} onChange={(e) => setFilter({ ...filter, topic: e.target.value })} />
          </label>
        )}
      </div>
      <ReviewPage
        key={JSON.stringify([library, filter, revision])}
        library={library}
        filter={filter}
        revision={revision}
        tasks={tasks}
      />
    </section>
  );
}

function ReviewPage({
  library,
  filter,
  revision,
  tasks,
}: {
  tasks: TaskState;
  library: string;
  filter: Filter;
  revision: string;
}) {
  const [pages, setPages] = useState<Cursor[]>([null]);
  const [hasNext, setHasNext] = useState(false);
  const [rows, setRows] = useState<Item[]>([]);
  const [keys, setKeys] = useState(new Set<string>());
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [status, setStatus] = useState("");
  const [entry, setEntry] = useState("");
  const [inspected, setInspected] = useState<LibraryPhoto>();
  function inspect(item: Item) {
    setInspected({
      rootId: item.rootId,
      path: item.path,
      width: null,
      height: null,
      capturedAt: null,
      cameraModel: null,
    });
  }
  const previewTask = inspected && tasks.thumbnails[inspected.rootId];
  const [rating, setRating] = useState("3");
  const target = draftTarget(library);
  const [draft, setDraft] = useState({
    site: target?.siteId ?? "本地待绑定",
    gallery: target?.galleryId ?? "本地待绑定",
    origin: target?.origin ?? "", account: target?.accountId ?? "", binding: target?.bindingId ?? "",
    audience: "Friends",
    gps: "strip",
    exif: "strip",
  });
  const [draftOpen, setDraftOpen] = useState(false);
  const lock = useRef(false);
  const selected = all || keys.size > 0;
  const inbox = filter.space === "inbox" || filter.space === "assets";
  useEffect(() => {
    let live = true;
    setBusy(true);
    setInspected(undefined);
    invoke<Item[]>("workflow_page", { library, filter, after: pages.at(-1), revision })
      .then((items) => {
        if (live) {
          setRows(items.slice(0, 64));
          setHasNext(items.length > 64);
        }
      })
      .catch((err) => {
        if (live) {
          setRows([]);
          setStatus(String(err));
        }
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [library, filter, pages, refresh, revision]);
  function clear() {
    setInspected(undefined);
    setAll(false);
    setKeys(new Set());
  }
  async function apply(action: string, value = "") {
    if (busy || lock.current || (!selected && action !== "undo")) return;
    lock.current = true;
    setBusy(true);
    try {
      const count = await invoke<number>("workflow_edit", {
        library,
        filter,
        revision,
        edit: { action, value, all, keys: [...keys], ...draft },
      });
      setStatus(count ? `已处理 ${count} 项` : "没有可撤销的审核操作");
      if (
        ["finish", "uncurate", "dismiss", "dislike", "later", "untopic", "position", "undo"].includes(action)
      ) {
        clear();
        setPages([null]);
      }
      if (action === "draft") setDraftOpen(false);
    } catch (err) {
      setStatus(String(err));
    } finally {
      lock.current = false;
      setRefresh((v) => v + 1);
    }
  }
  function toggle(key: string) {
    setInspected(undefined);
    if (all) {
      setStatus("请先清除全部匹配选择，再选择单张照片");
      return;
    }
    setKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  function button(label: string, action: string, value = "", extra = false) {
    return (
      <button
        disabled={busy || (!selected && action !== "undo") || extra}
        onClick={() => void apply(action, value)}
      >
        {label}
      </button>
    );
  }
  return (
    <div
      tabIndex={-1}
      onKeyDown={(event) => {
        const editing =
          event.target instanceof Element &&
          !!event.target.closest("input,textarea,select,[contenteditable=true],dialog");
        const cmd = reviewKey(
          event.key,
          event.ctrlKey || event.metaKey || event.altKey || event.shiftKey,
          editing || event.nativeEvent.isComposing,
          event.repeat,
        );
        if (cmd && inbox && selected && !busy) {
          event.preventDefault();
          void apply(cmd.action, cmd.value);
        }
      }}
    >
      <div className="review-tools">
        <button
          disabled={busy || !rows.length}
          onClick={() => setKeys(new Set([...keys, ...rows.map((i) => i.sha)]))}
        >
          选中本页
        </button>
        <button
          disabled={busy || !rows.length}
          onClick={() => {
            setAll(true);
            setKeys(new Set());
          }}
        >
          选中全部匹配
        </button>
        <button disabled={busy || !selected} onClick={clear}>
          清除选择
        </button>
        <button
          disabled={busy || all || keys.size !== 1 || !rows.some((i) => keys.has(i.sha))}
          onClick={() => {
            const item = rows.find((i) => keys.has(i.sha));
            if (item) inspect(item);
          }}
        >
          检查所选照片
        </button>
        <span>{all ? "已选全部匹配内容" : `已选 ${keys.size} 项`}</span>
      </div>
      {inbox && (
        <div className="review-tools">
          {button("保留 P", "flag", "keep")}
          {button("拒绝 X", "flag", "reject")}
          {button("取消标记 U", "flag", "unmarked")}
          <label>
            星级{" "}
            <select value={rating} onChange={(e) => setRating(e.target.value)}>
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          {button("应用评分", "stars", rating)}
          {button("收藏", "favorite", "1")}
          {button("取消收藏", "favorite", "0")}
          {button(
            filter.space === "assets" ? "加入待整理" : "完成整理",
            filter.space === "assets" ? "inbox" : "finish",
          )}
          {button("撤销审核", "undo")}
        </div>
      )}
      {(inbox || filter.space === "picks") && (
        <div className="review-tools">
          {button("加入精选池", "curate")}
          {inbox && button("生成 Mock 推荐", "mock")}
          {filter.space === "picks" && (
            <>
              {button("保留", "flag", "keep")}
              {button("不喜欢", "dislike")}
              {button("稍后处理", "later")}
              {button("忽略推荐", "dismiss")}
            </>
          )}
        </div>
      )}
      {filter.space === "picks" && <p>以下为独立的 Mock 推荐记录。</p>}
      {(inbox || filter.space === "curated") && (
        <div className="review-tools">
          <label>
            {inbox ? "标签" : "标签 / 专题 / 备注 / 顺序"}{" "}
            <input value={entry} onChange={(e) => setEntry(e.target.value)} />
          </label>
          {button("添加标签", "tag", entry, !entry.trim())}
          {button("移除标签", "untag", entry, !entry.trim())}
          {filter.space === "curated" && (
            <>
              {button("关联专题", "topic", entry, !entry.trim())}
              {button("移除专题关联", "untopic", entry, !entry.trim())}
              {button("设为专题封面", "cover", entry, !entry.trim() || all || keys.size !== 1)}
              {button("保存备注", "note", entry)}
              {button("保存排序值", "position", entry, !/^-?\d+$/.test(entry))}
              {button("移出精选池", "uncurate")}
            </>
          )}
        </div>
      )}
      {(filter.space === "curated" || filter.space === "drafts") && (
        <div className="review-tools">
          <button disabled={!selected || busy} onClick={() => setDraftOpen(!draftOpen)}>
            设置发布草稿
          </button>
          {draftOpen && (
            <>
              {target && target.audience !== draft.audience.toLowerCase() &&
                <p role="status">草稿受众与上次确认的 Gallery 受众不同。仅保存本地草稿，发布前须重新确认。</p>}
              <p>本地草稿目标 · {draft.site} / {draft.gallery}</p>
              <label>
                权限{" "}
                <select
                  value={draft.audience}
                  onChange={(e) => setDraft({ ...draft, audience: e.target.value })}
                >
                  <option>Friends</option>
                  <option>Public</option>
                </select>
              </label>
              {(["gps", "exif"] as const).map((k) => (
                <label key={k}>
                  {k.toUpperCase()}{" "}
                  <select value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}>
                    <option value="strip">移除</option>
                    <option value="keep">保留</option>
                  </select>
                </label>
              ))}
              {button("保存本地草稿", "draft", "", !draft.site.trim() || !draft.gallery.trim())}
            </>
          )}
        </div>
      )}
      {filter.space === "drafts" && <DraftUpload library={library} keys={[...keys]} all={all} />}
      <div className="review-tools">
        <button disabled={busy || pages.length === 1} onClick={() => setPages((p) => p.slice(0, -1))}>
          上一页
        </button>
        <span>第 {pages.length} 页</span>
        <button
          disabled={busy || !hasNext}
          onClick={() => {
            const last = rows[rows.length - 1];
            setPages((p) => [...p, [last.position, last.sha]]);
          }}
        >
          下一页
        </button>
        <span role="status">{busy ? "处理中…" : status}</span>
      </div>
      {!busy && !rows.length && (
        <p className="empty">
          {filter.space === "published" ? "暂无服务器同步的发布版本" : "当前范围没有照片"}
        </p>
      )}
      {inspected && (
        <PhotoInspector
          key={JSON.stringify([inspected.rootId, inspected.path])}
          library={library}
          photo={inspected}
          revision={revision}
          busy={tasks.busy}
          generating={tasks.thumbnailRoot === inspected.rootId}
          cacheVersion={previewTask?.status === "running" ? "running" : JSON.stringify(previewTask)}
          close={() => setInspected(undefined)}
          closePanel={() => setInspected(undefined)}
          step={(delta) => {
            const next =
              rows[rows.findIndex((i) => i.rootId === inspected.rootId && i.path === inspected.path) + delta];
            if (next) {
              inspect(next);
              setAll(false);
              setKeys(new Set([next.sha]));
            }
          }}
        />
      )}
      <div className="review-grid">
        {rows.map((item) => (
          <Tile
            key={item.sha}
            library={library}
            item={item}
            checked={all || keys.has(item.sha)}
            toggle={() => toggle(item.sha)}
          />
        ))}
      </div>
    </div>
  );
}
