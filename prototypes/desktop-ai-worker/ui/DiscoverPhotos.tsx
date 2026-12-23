import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { PhotoInspector } from "./PhotoInspector.tsx";
import type { LibraryPhoto } from "./photoPages.ts";
import { requestThumbnail } from "./galleryImages.ts";
import { folderName } from "./folders.ts";
import { Timeline } from "./Timeline.tsx";
import { PlaceMap } from "./PlaceMap.tsx";
import { DiscoveryFilters } from "./DiscoveryFilters.tsx";
import { useQuery, type Bounds, type Catalog, type Criteria } from "./discovery.ts";

export type DiscoverMode = "timeline" | "map" | "search";
interface Tasks {
  busy: boolean;
  thumbnailRoot: number | null;
  thumbnails: Record<number, { status: string; generated: number } | undefined>;
}
interface Cursor {
  root: number;
  path: string;
  missing: number;
  value: number | string;
}
interface Photo {
  rootId: number;
  path: string;
  moment: string | null;
  timeSource: string;
  sha: string | null;
  stars: number;
  cursor: Cursor;
}
const sorts = {
  capture: "拍摄时间（缺失时用文件时间）",
  import: "导入时间",
  name: "文件名",
  size: "文件大小",
  pixels: "图片尺寸（像素数）",
  stars: "星级评分",
  modified: "最近修改时间",
};

function Thumbnail({ catalog, photo, cache }: { catalog: Catalog; photo: Photo; cache?: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    setUrl("");
    const job = requestThumbnail(
      catalog.library,
      photo,
      setUrl,
      () => setUrl(""),
      256,
      photo.sha ?? undefined,
    );
    return () => job.cancel();
  }, [catalog.library, photo.rootId, photo.path, photo.sha, cache]);
  return <span className="review-image">{url ? <img src={url} alt="" /> : "暂无缩略图"}</span>;
}

export function DiscoverPhotos({
  catalog,
  mode,
  tasks,
}: {
  catalog: Catalog;
  mode: DiscoverMode;
  tasks: Tasks;
}) {
  const [filter, setFilter] = useState<Criteria>({});
  const [day, setDay] = useState("");
  const [area, setArea] = useState<Bounds | null>(null);
  const [sort, setSort] = useState("capture");
  const [desc, setDesc] = useState(true);
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const criteria = { ...filter, ...(day ? { day } : {}), ...(area ? { bounds: area } : {}) };
  return (
    <section className="discovery">
      <DiscoveryFilters
        apply={(next) => {
          setFilter(next);
          setDay("");
          setArea(null);
        }}
      />
      <div className="discovery-body">
        {mode === "timeline" && (
          <Timeline
            refresh={refresh}
            key={JSON.stringify(filter)}
            catalog={catalog}
            filter={filter}
            day={day}
            select={setDay}
          />
        )}
        {mode === "map" && (
          <PlaceMap
            refresh={refresh}
            key={JSON.stringify(filter)}
            catalog={catalog}
            filter={filter}
            selected={area}
            select={setArea}
          />
        )}
        {notice && <p role="status">{notice}</p>}
        {(mode === "search" || (mode === "timeline" && day) || (mode === "map" && area)) && (
          <>
            <div className="review-tools">
              <label>
                排序{" "}
                <select value={sort} onChange={(e) => setSort(e.target.value)}>
                  {Object.entries(sorts).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button onClick={() => setDesc((d) => !d)}>{desc ? "降序" : "升序"}</button>
            </div>
            <Results
              key={JSON.stringify([criteria, sort, desc, refresh])}
              catalog={catalog}
              filter={criteria}
              sort={sort}
              desc={desc}
              tasks={tasks}
              changed={(n) => {
                setNotice(`已更新 ${n} 个内容版本`);
                setRefresh((v) => v + 1);
              }}
            />
          </>
        )}
      </div>
    </section>
  );
}

function Results({
  catalog,
  filter,
  sort,
  desc,
  tasks,
  changed,
}: {
  catalog: Catalog;
  filter: Criteria;
  sort: string;
  desc: boolean;
  tasks: Tasks;
  changed: (n: number) => void;
}) {
  const [pages, setPages] = useState<(Cursor | null)[]>([null]);
  const [chosen, setChosen] = useState(new Set<string>());
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tag, setTag] = useState("");
  const [status, setStatus] = useState("");
  const [inspected, setInspected] = useState<LibraryPhoto>();
  const { data, error } = useQuery<Photo[]>(catalog, {
    kind: "page",
    filter,
    sort,
    desc,
    after: pages.at(-1),
  });
  const rows = data?.slice(0, 64) ?? [];
  function inspect(p: Photo) {
    setInspected({ ...p, width: null, height: null, capturedAt: p.moment, cameraModel: null });
  }
  async function edit(action: string, value: string) {
    if (busy) return;
    setBusy(true);
    try {
      const count = await invoke<number>("workflow_edit", {
        ...catalog,
        filter: { space: "assets", discovery: filter },
        edit: { action, value, all, keys: [...chosen] },
      });
      changed(count);
    } catch (err) {
      setStatus(String(err));
    } finally {
      setBusy(false);
    }
  }
  const disabled = busy || (!all && !chosen.size);
  const task = inspected && tasks.thumbnails[inspected.rootId];
  return (
    <section aria-label="匹配照片">
      <div className="review-tools">
        <button
          disabled={!rows.length || busy}
          onClick={() => {
            setAll(true);
            setChosen(new Set());
          }}
        >
          选择全部匹配
        </button>
        <button
          disabled={busy}
          onClick={() => {
            setAll(false);
            setChosen(new Set());
          }}
        >
          清除选择
        </button>
        <span>{all ? "全部匹配内容" : `已选 ${chosen.size} 项`}</span>
        <button disabled={disabled} onClick={() => void edit("flag", "keep")}>
          保留
        </button>
        <button disabled={disabled} onClick={() => void edit("flag", "reject")}>
          拒绝
        </button>
        <button disabled={disabled} onClick={() => void edit("favorite", "1")}>
          收藏
        </button>
        <button disabled={disabled} onClick={() => void edit("curate", "")}>
          加入精选池
        </button>
        <input aria-label="批量标签" value={tag} onChange={(e) => setTag(e.target.value)} />
        <button disabled={disabled || !tag.trim()} onClick={() => void edit("tag", tag.trim())}>
          添加标签
        </button>
      </div>
      <div className="review-tools">
        <button
          disabled={pages.length === 1 || busy}
          onClick={() => {
            setInspected(undefined);
            setPages((p) => p.slice(0, -1));
          }}
        >
          上一页
        </button>
        <span>第 {pages.length} 页</span>
        <button
          disabled={!data || data.length <= 64 || busy}
          onClick={() => {
            setInspected(undefined);
            setPages([...pages, rows[63].cursor]);
          }}
        >
          下一页
        </button>
      </div>
      {(status || error) && <p role="alert">{status || error}</p>}
      {!error && !data && <p>正在读取照片…</p>}
      {data && !rows.length && <p>当前条件没有匹配照片。</p>}
      {inspected && (
        <PhotoInspector
          key={JSON.stringify([inspected.rootId, inspected.path])}
          {...catalog}
          photo={inspected}
          busy={tasks.busy}
          generating={tasks.thumbnailRoot === inspected.rootId}
          cacheVersion={task?.status === "running" ? "running" : JSON.stringify(task)}
          close={() => setInspected(undefined)}
          closePanel={() => setInspected(undefined)}
          step={(d) => {
            const next =
              rows[rows.findIndex((r) => r.rootId === inspected.rootId && r.path === inspected.path) + d];
            if (next) inspect(next);
          }}
        />
      )}
      <div className="review-grid">
        {rows.map((p) => (
          <article className="review-tile" key={JSON.stringify([p.rootId, p.path])}>
            <button className="discovery-photo" title={p.path} onClick={() => inspect(p)}>
              <Thumbnail catalog={catalog} photo={p} cache={tasks.thumbnails[p.rootId]?.status} />
              <strong>{folderName(p.path)}</strong>
            </button>
            <small>
              {p.moment?.replace("T", " ")} · {p.timeSource}
            </small>
            {["import", "modified", "size", "pixels"].includes(sort) && (
              <small>
                {sorts[sort as keyof typeof sorts]} ·{" "}
                {p.cursor.missing
                  ? "未知"
                  : sort === "import" || sort === "modified"
                    ? new Date(Number(p.cursor.value) * 1000).toLocaleString()
                    : Number(p.cursor.value).toLocaleString() + (sort === "size" ? " 字节" : " px")}
              </small>
            )}
            <label>
              <input
                type="checkbox"
                disabled={!p.sha || all || busy}
                checked={!!p.sha && (all || chosen.has(p.sha))}
                onChange={() => {
                  if (p.sha) {
                    const keys = new Set(chosen);
                    if (keys.has(p.sha)) keys.delete(p.sha);
                    else keys.add(p.sha);
                    setChosen(keys);
                  }
                }}
              />{" "}
              选择 · {p.stars} 星
            </label>
          </article>
        ))}
      </div>
    </section>
  );
}
