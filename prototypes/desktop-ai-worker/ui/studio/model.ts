import type { LibraryPhoto } from "../photoPages.ts";
import type { StoryChapter } from "./story.ts";
export type Photo = LibraryPhoto & {
  sha: string;
  imported: number;
  latitude: number | null;
  longitude: number | null;
  bytes?: number | null;
  cameraMake?: string | null;
  perceptualV1?: string | null;
  missing?: boolean;
};
export const layouts = ["Masonry", "Grid", "Justified", "Editorial", "Story"] as const;
export type Layout = (typeof layouts)[number];
export type Edit = {
  flag?: "精选" | "排除" | "待处理";
  stars?: number;
  tag?: string;
  caption?: string;
  focus?: number;
  hidden?: boolean;
  wide?: boolean;
};
export type ConfirmedMetadata = {
  date?: string;
  make?: string;
  model?: string;
};
export type Album = {
  classificationReview?: import("./classification.ts").Decisions;
  smartAlbums?: import("./classification.ts").SmartAlbum[];
  id: string;
  libraryId?: string;
  revision: number;
  title: string;
  description: string;
  updated: number;
  roots: number[];
  shallow: number[];
  pins: string[];
  refs: Record<string, Photo>;
  edits: Record<string, Edit>;
  picks: string[];
  order: string[];
  cover: string;
  layout: Layout;
  gap: number;
  columns: number;
  duplicateRepresentatives?: Record<string, Photo>;
  captureGroups?: Record<string, { representative: string; members: string[] } | null>;
  confirmedMetadata?: Record<string, ConfirmedMetadata>;
  ignoredTopics?: Record<string, true>;
  storyChapters?: StoryChapter[];
};
export const catalogId = (a: Album) => a.libraryId ?? a.id;

export function sharedAlbum(id: string, title: string, description: string, source: Album, members: Photo[] = [], cover = "") {
  const next = {
    ...album(id, title, description),
    libraryId: catalogId(source),
    roots: [...source.roots],
    shallow: [...source.shallow],
  };
  const pinned = new Set(source.pins);
  const available = members.filter((p) => !p.missing && (covered(p, source) ||
    (pinned.has(p.sha) && source.refs[p.sha] && locationKey(source.refs[p.sha]) === locationKey(p))));
  const selected = editPhotos(next, available, { flag: "精选" });
  return {
    ...selected,
    pins: available.filter((p) => !covered(p, source)).map((p) => p.sha),
    cover: selected.picks.includes(cover) ? cover : "",
  };
}

export function album(id: string, title: string, description = ""): Album {
  return {
    id,
    title,
    description,
    updated: Date.now(),
    revision: 0,
    roots: [],
    shallow: [],
    pins: [],
    refs: {},
    edits: {},
    picks: [],
    order: [],
    cover: "",
    layout: "Masonry",
    gap: 12,
    columns: 3,
  };
}
export function displayed(a: Album) {
  return a.order.filter((k) => !a.edits[k]?.hidden);
}
export function editPhotos(a: Album, photos: Photo[], patch: Edit) {
  const keys = new Set(photos.map((p) => p.sha));
  const edits = { ...a.edits },
    refs = { ...a.refs };
  for (const p of photos) {
    const k = p.sha,
      prev = edits[k] ?? {};
    edits[k] = { ...prev, ...patch };
    if (patch.flag === "精选" && prev.flag !== "精选") edits[k].hidden = false;
    refs[k] = p;
  }
  const update = (order: string[]) =>
    patch.flag === "精选"
      ? [...new Set([...order, ...keys])]
      : patch.flag
        ? order.filter((k) => !keys.has(k))
        : order;
  const b = { ...a, edits, refs, picks: update(a.picks), order: update(a.order) };
  if (!displayed(b).includes(b.cover)) b.cover = "";
  return b;
}
export function covered(p: Photo, a: Album) {
  return a.roots.includes(p.rootId) && (!a.shallow.includes(p.rootId) || !/[\\/]/.test(p.path));
}
export function scope(a: Album, raw: Photo[]) {
  const map = new Map<string, Photo>();
  for (const p of raw) if (p.sha && covered(p, a) && (!map.has(p.sha) || (map.get(p.sha)?.missing && !p.missing)))
    map.set(p.sha, p);
  if (a.duplicateRepresentatives) {
    const candidates = new Map(raw.filter((p) => covered(p, a)).map((p) => [locationKey(p), p]));
    for (const [key, ref] of Object.entries(a.duplicateRepresentatives)) {
      if (!covered(ref, a)) continue;
      const match = candidates.get(locationKey(ref));
      if (match?.sha === key) map.set(key, match);
      else map.set(key, { ...ref, missing: true });
    }
  }
  for (const key of a.picks)
    if (!map.has(key)) {
      const ref = a.refs[key];
      const pin =
        a.pins.includes(key) &&
        raw.find((p) => p.sha === key && p.rootId === ref.rootId && p.path === ref.path);
      map.set(key, pin || { ...ref, missing: true });
    }
  return map;
}
export function locationKey(p: Pick<Photo, "rootId" | "path">) {
  return JSON.stringify([p.rootId, p.path]);
}
export function affected(a: Album, raw: Photo[], root: number) {
  const rest = { ...a, roots: a.roots.filter((r) => r !== root) };
  const left = new Set(raw.filter((p) => covered(p, rest)).map((p) => p.sha));
  return [...scope(a, raw).values()].filter((p) => p.rootId === root && !left.has(p.sha));
}
export function remove(a: Album, raw: Photo[], root: number, keep: boolean) {
  const hit = affected(a, raw, root);
  const detached = hit.filter((p) => a.edits[p.sha]?.flag === "精选");
  const next = editPhotos(a, keep ? [] : detached, { flag: "待处理" });
  const refs = { ...next.refs };
  const roots = a.roots.filter((r) => r !== root);
  for (const p of raw) if (covered(p, { ...a, roots }) && refs[p.sha]) refs[p.sha] = p;
  if (keep) for (const p of detached) refs[p.sha] = p;
  return {
    ...next,
    refs,
    roots,
    pins: [...new Set([...a.pins, ...(keep ? detached.map((p) => p.sha) : [])])].filter((k) =>
      next.picks.includes(k),
    ),
    duplicateRepresentatives: a.duplicateRepresentatives && Object.fromEntries(
      Object.entries(a.duplicateRepresentatives).filter(([, p]) => p.rootId !== root),
    ),
  };
}
export function move<T>(order: T[], from: number, to: number) {
  const next = order.slice();
  if (from >= 0 && to >= 0 && from < order.length && to < order.length)
    next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
export function releaseLabel(state: string, current = false) {
  if (state === "pending_review") return "上传完成，待审核";
  if (state === "approved") return current ? "已发布" : "审核通过 · 尚未确认上线";
  return (
    (
      {
        queued: "排队中",
        preparing: "生成展示副本",
        uploading: "上传及校验中",
        failed: "上传失败",
        paused: "已暂停", cancelled: "已取消",
        rejected: "审核未通过", superseded: "已由其他版本替换",
      } as Record<string, string>
    )[state] ?? "无法确认发布状态"
  );
}

// Keep the sequence number and extension of long camera filenames visible.
export function shortName(name: string) {
  const chars = Array.from(name);
  return chars.length > 15 ? "…" + chars.slice(-13).join("") : name;
}
