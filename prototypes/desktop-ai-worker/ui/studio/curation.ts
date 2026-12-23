import { covered, editPhotos, locationKey, type Album, type ConfirmedMetadata, type Photo } from "./model.ts";

export type Suggestion = { id: string; title: string; photos: Photo[]; reason?: string };

export function calendarDate(value: string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
  const date = new Date(value + "T00:00:00Z");
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) return date;
}

export function effectiveMetadata(photo: Photo, confirmed?: ConfirmedMetadata) {
  const originalDay = photo.capturedAt?.slice(0, 10);
  const day = confirmed?.date ?? originalDay;
  return {
    day,
    // A confirmed date does not supply a time. Retain file precision only when
    // the calendar day still agrees and the original includes a clock time.
    time: day === originalDay && photo.capturedAt?.includes("T") ? photo.capturedAt : undefined,
    cameraMake: confirmed?.make ?? photo.cameraMake?.trim(),
    cameraModel: confirmed?.model ?? photo.cameraModel?.trim(),
  };
}

export function confirmMetadata(a: Album, sha: string, values: ConfirmedMetadata): Album {
  const confirmedMetadata = { ...a.confirmedMetadata };
  const fields = {
    date: values.date || undefined,
    make: values.make?.trim().slice(0, 100) || undefined,
    model: values.model?.trim().slice(0, 100) || undefined,
  };
  if (fields.date && !calendarDate(fields.date)) return a;
  if (fields.date || fields.make || fields.model) confirmedMetadata[sha] = fields;
  else delete confirmedMetadata[sha];
  return { ...a, confirmedMetadata };
}

type IndexedPath = Pick<Photo, "rootId" | "path">;
export type SimilarityGroup = { anchor: IndexedPath; members: { photo: IndexedPath; distance: number }[] };

export function similarityResults(
  groups: SimilarityGroup[],
  indexed: readonly Photo[],
  scope: ReadonlyMap<string, Photo>,
) {
  const contentAt = new Map(indexed.map((photo) => [locationKey(photo), photo.sha]));
  return groups.flatMap(({ anchor, members }, i) => {
    const seen = new Set<string>();
    const group = [{ photo: anchor, distance: 0 }, ...members].flatMap(({ photo, distance }) => {
      const sha = contentAt.get(locationKey(photo));
      const p = sha ? scope.get(sha) : undefined;
      if (!p || p.missing || seen.has(p.sha)) return [];
      seen.add(p.sha);
      return [{ p, basis: "第 " + (i + 1) + " 组 · 感知哈希距离 " + distance }];
    });
    return group.length > 1 ? group : [];
  });
}

export function exactCopies(a: Album, raw: Photo[], sources: { id: number; path: string }[] = []) {
  return copyInventory(a, raw, sources).duplicates;
}

export function copyInventory(a: Album, raw: Photo[], sources: { id: number; path: string }[]) {
  const roots = new Map(sources.map((source) => [source.id, source.path.replaceAll("\\", "/").replace(/\/$/, "")]));
  const registered = new Set<string>();
  const groups = new Map<string, Map<string, Photo>>();
  for (const p of raw) {
    if (!covered(p, a)) continue;
    const root = roots.get(p.rootId);
    const path = root ? root + "/" + p.path.replaceAll("\\", "/") : locationKey(p);
    registered.add(path);
    if (!p.sha || p.bytes == null) continue;
    const key = JSON.stringify([p.sha, p.bytes]);
    let paths = groups.get(key);
    if (!paths) groups.set(key, paths = new Map());
    const previous = paths.get(path);
    const preferred = a.duplicateRepresentatives?.[p.sha];
    if (!previous || (preferred && locationKey(preferred) === locationKey(p))) paths.set(path, p);
  }
  const duplicates = [...groups.values()].filter((paths) => paths.size > 1).map((paths) => [...paths.values()]);
  return { paths: registered.size, duplicates };
}

export function chooseCopy(a: Album, group: Photo[], selected?: Photo) {
  const first = group[0];
  if (!first || (selected && (group.length < 2 || first.bytes == null || !group.includes(selected)
    || selected.missing || group.some((p) => p.sha !== first.sha || p.bytes !== first.bytes || !covered(p, a))))) return a;
  const duplicateRepresentatives = { ...a.duplicateRepresentatives };
  if (selected) duplicateRepresentatives[first.sha] = selected;
  else delete duplicateRepresentatives[first.sha];
  return { ...a, duplicateRepresentatives };
}

function distance(a: bigint, b: bigint) {
  let bits = a ^ b;
  let count = 0;
  while (bits && count <= 8) {
    bits &= bits - 1n;
    count++;
  }
  return count;
}

export function captureSuggestions(photos: Photo[], confirmed?: Album["confirmedMetadata"]): Suggestion[] {
  const sources = new Map<string, { photo: Photo; time: number; captured: string; hash: bigint }[]>();
  for (const photo of photos) {
    const { cameraMake, cameraModel, time: captured } = effectiveMetadata(photo, confirmed?.[photo.sha]);
    if (photo.missing || !cameraMake || !cameraModel || !captured
      || !photo.perceptualV1 || !/^[a-f0-9]{16}$/.test(photo.perceptualV1)) continue;
    // EXIF wall time is compared only within the same source, directory and camera metadata.
    const time = Date.parse(captured + "Z");
    if (!Number.isFinite(time)) continue;
    const key = JSON.stringify([photo.rootId, photo.path.replaceAll("\\", "/").split("/").slice(0, -1),
      cameraMake, cameraModel]);
    const items = sources.get(key) ?? [];
    items.push({ photo, time, captured, hash: BigInt("0x" + photo.perceptualV1) });
    sources.set(key, items);
  }
  const groups: Suggestion[] = [];
  for (const items of sources.values()) {
    items.sort((a, b) => a.time - b.time || a.photo.path.localeCompare(b.photo.path));
    let start = 0;
    while (start < items.length) {
      const group = [items[start]];
      let end = start + 1;
      while (end < items.length && group.length < 12 && items[end].time - items[start].time <= 2000
        && group.every((member) => distance(member.hash, items[end].hash) <= 8)) {
        group.push(items[end++]);
      }
      if (group.length >= 2) {
        const photos = group.map(({ photo }) => photo);
        groups.push({
          id: JSON.stringify(photos.map((p) => p.sha).sort()),
          title: group[0].captured.replace("T", " "),
          photos,
        });
      }
      start = end;
    }
  }
  return groups.sort((a, b) => b.title.localeCompare(a.title));
}

const topicReasons: Record<string, string> = {
  day: "同一天拍摄，依据照片的拍摄日期或你确认的日期。",
  month: "同一个月拍摄，依据照片的拍摄日期或你确认的日期。",
  weekend: "同一个周六或周日拍摄，依据照片的拍摄日期或你确认的日期。",
  camera: "同一相机，依据文件元数据或你确认的机型。",
  region: "文件 GPS 落在同一约 2 公里的坐标网格，地点各有可能。",
  tag: "你在此影集填写了相同标签。",
  session: "同来源、同目录和机型，拍摄间隔不超过 45 分钟，整个建议跨度不超过 3 小时。",
};

function gpsRegion(p: Photo) {
  const { latitude, longitude } = p;
  if (latitude == null || longitude == null || !Number.isFinite(latitude) || !Number.isFinite(longitude)
    || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || (latitude === 0 && longitude === 0)) return;
  return [latitude, longitude].map((coord) => (Math.floor(coord * 50) / 50).toFixed(2)).join(", ");
}

export function albumSuggestions(a: Album, photos: Photo[]): Suggestion[] {
  const topics = new Map<string, Suggestion>();
  const sessions = new Map<string, { photo: Photo; time: number }[]>();
  function add(kind: string, name: string, p: Photo, title = name) {
    const id = kind + ":" + name;
    if (a.ignoredTopics?.[id]) return;
    let suggestion = topics.get(id);
    if (!suggestion) topics.set(id, suggestion = { id, title, reason: topicReasons[kind], photos: [] });
    suggestion.photos.push(p);
  }
  for (const p of photos) {
    if (p.missing || a.edits[p.sha]?.flag === "排除") continue;
    const { day, time: captured, cameraMake, cameraModel } = effectiveMetadata(p, a.confirmedMetadata?.[p.sha]);
    const date = calendarDate(day);
    if (date && day) {
      add("day", day, p);
      add("month", day.slice(0, 7), p);
      const weekday = date.getUTCDay();
      if (weekday === 0 || weekday === 6) {
        if (weekday === 0) date.setUTCDate(date.getUTCDate() - 1);
        const saturday = date.toISOString().slice(0, 10);
        add("weekend", saturday, p, saturday + " 周末");
      }
    }
    if (cameraModel) add("camera", [cameraMake, cameraModel].filter(Boolean).join(" "), p);
    const region = gpsRegion(p);
    if (region) add("region", region, p, "GPS 附近 · " + region);
    const tag = a.edits[p.sha]?.tag?.trim();
    if (tag) add("tag", tag, p, "标签 · " + tag);
    const time = Date.parse(captured + "Z");
    if (date && cameraMake && cameraModel && Number.isFinite(time)) {
      const dir = p.path.replaceAll("\\", "/").split("/").slice(0, -1);
      const key = JSON.stringify([p.rootId, dir, cameraMake, cameraModel]);
      const items = sessions.get(key) ?? [];
      items.push({ photo: p, time });
      sessions.set(key, items);
    }
  }
  for (const items of sessions.values()) {
    items.sort((x, y) => x.time - y.time || x.photo.sha.localeCompare(y.photo.sha));
    let start = 0;
    while (start < items.length) {
      let end = start + 1;
      while (end < items.length && items[end].time - items[end - 1].time <= 45 * 60_000
        && items[end].time - items[start].time <= 3 * 60 * 60_000) end++;
      if (end - start >= 3) {
        const first = items[start].photo;
        for (let i = start; i < end; i++) {
          add("session", first.sha, items[i].photo, "拍摄活动 · " + first.capturedAt?.replace("T", " "));
        }
      }
      start = end;
    }
  }
  return [...topics.values()]
    .filter(({ photos }) => photos.length >= 2)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function adoptTopic(a: Album, suggestion: Suggestion, unchecked: ReadonlySet<string>) {
  const selected = suggestion.photos.filter((p) => !unchecked.has(p.sha) && !p.missing
    && a.edits[p.sha]?.flag !== "排除" && a.edits[p.sha]?.flag !== "精选");
  return selected.length ? editPhotos(a, selected, { flag: "精选" }) : a;
}
