import { effectiveMetadata } from "./curation.ts";
import { catalogId, covered, editPhotos, type Album, type Photo } from "./model.ts";

export type Suggestions = { version: string; items: Record<string, { tags: string[]; scores: Record<string, number> }> };
export type Decisions = Record<string, { include: string[]; reject: string[] }>;
export const facets = {
  对象: ["模型摄影", "机甲", "手办", "玩具", "人物", "动物", "风景", "建筑", "食物", "植物", "车辆"],
  阶段: ["制作过程", "工作台", "成品"],
  构图: ["横构图", "竖构图", "方形", "全景"],
  背景: ["暗色背景", "浅色背景"],
  色彩: ["冷色", "暖色", "中性", "黑白"],
  分析: ["已分类", "未分析", "未确定", "人工修正", "暂不可用"],
  关系: ["完全重复", "相似候选"],
};
export const labels = [...facets.对象, ...facets.阶段, ...facets.背景, ...facets.色彩];
export type Rules = {
  include: string[];
  exclude: string[];
  all?: boolean;
  omit?: string[];
  camera?: string;
  tag?: string;
  from?: string;
  to?: string;
  minWidth?: string;
  maxWidth?: string;
  minMB?: string;
  maxMB?: string;
};
export const emptyRules: Rules = { include: [], exclude: [] };
export type SmartAlbum = {
  name: string; pinned?: boolean; version: 1; library: string; members: string[];
  view: { filter: string; query: string; stars: string; sort: string; rules: Rules };
};

export function decide(current: Decisions, photos: Photo[], tag: string, action: "include" | "reject" | "restore") {
  const next = { ...current };
  const label = tag.trim();
  if (!label) return current;
  for (const p of photos) {
    const old = next[p.sha];
    const entry = { include: old?.include.filter(x => x !== label) ?? [], reject: old?.reject.filter(x => x !== label) ?? [] };
    if (action !== "restore") entry[action].push(label);
    if (!entry.include.length && !entry.reject.length) delete next[p.sha];
    else next[p.sha] = entry;
  }
  return next;
}

export function rowFor(p: Photo, a: Album, corrections: Decisions, data: Suggestions, copies: number, similar: boolean) {
  const suggestion = data.items[p.sha.toLowerCase()];
  const correction = corrections[p.sha];
  const tags = new Set([...(suggestion?.tags ?? []), ...correction?.include ?? []]);
  for (const tag of correction?.reject ?? []) tags.delete(tag);
  const semantic = !!suggestion && (Object.keys(suggestion.scores).length > 0 || suggestion.tags.includes("未确定"));
  if (correction?.include.some(t => facets.对象.includes(t))) tags.delete("未确定");
  const terms = [...tags, a.edits[p.sha]?.tag || ""].join(" ").toLowerCase();
  tags.add(semantic ? "已分类" : "未分析");
  if (correction) tags.add("人工修正");
  if (p.missing) tags.add("暂不可用");
  if (p.width && p.height) {
    tags.add(p.width === p.height ? "方形" : p.width > p.height ? "横构图" : "竖构图");
    if (p.width >= 2 * p.height) tags.add("全景");
  }
  if (copies > 1) tags.add("完全重复");
  if (similar) tags.add("相似候选");
  const meta = effectiveMetadata(p, a.confirmedMetadata?.[p.sha]);
  const camera = [meta.cameraMake, meta.cameraModel].join(" ").toLowerCase();
  return { p, tags, terms, semantic, correction, day: meta.day, camera, copies,
    text: [p.path, meta.time || meta.day, camera, terms].join(" ").toLowerCase() };
}
export type Row = ReturnType<typeof rowFor>;

export function evaluate(rows: Row[], rules: Rules) {
  const groups = Object.values(facets);
  const required = groups.map(group => group.filter(t => rules.include.includes(t)));
  const excluded = groups.map(group => group.filter(t => rules.exclude.includes(t)));
  const counts = new Map<string, number>();
  const result: Photo[] = [];
  let paths = 0;
  const omitted = new Set(rules.omit);
  const camera = rules.camera?.trim().toLowerCase();
  const tag = rules.tag?.trim().toLowerCase();
  for (const r of rows) {
    const { p, tags, day } = r;
    if (omitted.has(p.sha)) continue;
    if ((camera && !r.camera.includes(camera)) || (tag && !r.terms.includes(tag)) ||
        (rules.from && (!day || day < rules.from)) || (rules.to && (!day || day > rules.to)) ||
        (rules.minWidth && (!p.width || p.width < +rules.minWidth)) || (rules.maxWidth && (!p.width || p.width > +rules.maxWidth)) ||
        (rules.minMB && (p.bytes == null || p.bytes < +rules.minMB * 1e6)) ||
        (rules.maxMB && (p.bytes == null || p.bytes > +rules.maxMB * 1e6))) continue;
    let miss = -1;
    for (let i = 0; i < groups.length; i++) {
      const wanted = required[i];
      if (excluded[i].some(t => tags.has(t) ||
          (i < 2 && !r.semantic && !r.correction?.reject.includes(t))) ||
          (wanted.length && !(rules.all ? wanted.every(t => tags.has(t)) : wanted.some(t => tags.has(t))))) {
        if (miss !== -1) { miss = -2; break; }
        miss = i;
      }
    }
    if (miss === -2) continue;
    if (miss === -1) { result.push(p); paths += r.copies; }
    for (const t of miss === -1 ? tags : groups[miss]) {
      if (tags.has(t)) counts.set(t, (counts.get(t) || 0) + 1);
    }
  }
  return { result, paths, counts };
}

export function toggle(rules: Rules, tag: string, mode: "include" | "exclude") {
  const next = { ...rules, include: rules.include.filter(t => t !== tag), exclude: rules.exclude.filter(t => t !== tag) };
  if (!rules[mode].includes(tag)) next[mode].push(tag);
  return next;
}

export function appendToAlbum(source: Album, target: Album, photos: Photo[]) {
  if (catalogId(source) !== catalogId(target)) throw Error("只能添加到同一图库的影集。");
  const picked = new Set(target.picks);
  const add = photos.filter(p => !p.missing && !picked.has(p.sha));
  const next = editPhotos(target, add, { flag: "精选" });
  return { ...next, pins: [...new Set([...target.pins, ...add.filter(p => !covered(p, target)).map(p => p.sha)])] };
}

// Same V1 Hamming threshold as queries.rs. Work on the content-deduplicated scope.
function bits(n: number) {
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
export function similarKeys(photos: Photo[]) {
  const rows = photos.flatMap(p => p.missing || !p.perceptualV1 || !/^[a-f0-9]{16}$/.test(p.perceptualV1) ? [] :
    [{ sha: p.sha, a: parseInt(p.perceptualV1.slice(0, 8), 16), b: parseInt(p.perceptualV1.slice(8), 16) }]);
  const hits = new Set<string>();
  // At distance <=8 one of five bands must differ by <=1 bit.
  for(let band=0;band<5;band++){
    const buckets=new Map<number,number[]>();
    const keys=rows.map(({a,b},i)=>{
      const k=[a&8191,(a>>>13)&8191,(a>>>26)|((b&127)<<6),(b>>>7)&8191,b>>>20][band];
      const bucket=buckets.get(k);
      if(bucket) bucket.push(i);
      else buckets.set(k,[i]);
      return k;
    });
    for(let i=0;i<rows.length;i++){
      const x=rows[i];
      if(hits.has(x.sha)) continue;
      search: for(let bit=-1;bit<(band===4?12:13);bit++){
        const group=buckets.get(keys[i]^(bit===-1?0:1<<bit));
        if(group) for(const j of group){
          const y=rows[j];
          if(x.sha!==y.sha && bits(x.a^y.a)+bits(x.b^y.b)<=8){
            hits.add(x.sha); hits.add(y.sha);
            break search;
          }
        }
      }
    }
  }
  return hits;
}

export function storeSmart(items:SmartAlbum[], next:SmartAlbum, original?:SmartAlbum) {
  const name=next.name.trim();
  if (!name || name.length>64 || items.some(x=>x!==original && x.name===name)) throw Error("请输入不重复的影集名称");
  if (original && (!items.includes(original) || original.library!==next.library)) throw Error("请重新选择同图库影集");
  const value={...next,name};
  return (original ? items.map(x=>x===original ? value : x) : [...items,value])
    .sort((x,y)=>Number(!!y.pinned)-Number(!!x.pinned));
}

// Rust serializes object keys in sorted order. Compare by rule semantics after a reopen.
export function sameView(a: SmartAlbum["view"], b: SmartAlbum["view"]) {
  const key = (v: SmartAlbum["view"]) => JSON.stringify([
    [...v.rules.omit ?? []].sort(), v.filter, v.query, v.sort, v.stars,
    [...v.rules.include].sort(), [...v.rules.exclude].sort(), !!v.rules.all,
    v.rules.camera || "", v.rules.tag || "", v.rules.from || "", v.rules.to || "",
    v.rules.minWidth || "", v.rules.maxWidth || "", v.rules.minMB || "", v.rules.maxMB || "",
  ]);
  return key(a) === key(b);
}
