import { calendarDate, effectiveMetadata } from "./curation.ts";
import type { Album, ConfirmedMetadata, Photo } from "./model.ts";

export type SearchFilter =
  | { kind: "date"; label: string; since: string; until: string }
  | { kind: "weekend"; label: string }
  | { kind: "camera" | "place"; label: string; value: string };

const normalized = (value: string) => value.normalize("NFKC").trim().toLowerCase();
const cameraNames = ({ cameraMake, cameraModel }: ReturnType<typeof effectiveMetadata>) =>
  [cameraMake, cameraModel, [cameraMake, cameraModel].filter(Boolean).join(" ")]
  .filter((name): name is string => !!name).map(normalized);
const visualNegation = /没有|不包含|不含|不出现|不要|排除|无人|非人物|无人物|无行人|无路人|不带/u;
const unresolvedMetadata = /(?:去年|今年|前年|昨天|今天|上周|上月|周末|星期|礼拜|GPS|地点|相机|机型|拍摄于|在.{1,24}拍|用.{1,24}拍|\d{4}年|\d{4}-\d{2})/iu;
const qualifier = /^(\d{4})年(?:(\d{1,2})月(?:(\d{1,2})日)?)?(?:拍摄的|拍的|[，,]\s*|$)/u;
const explicit = /^(相机|地点标签)[:：]\s*(?:"([^"]+)"|“([^”]+)”)\s*(?:[，,]\s*)?/u;
const naturalCamera = /^用(.{1,60}?)(?:拍摄的|拍的)/u;

function dateRange(yyyy: string, mm?: string, dd?: string) {
  const year = Number(yyyy), month = Number(mm ?? 1), day = Number(dd ?? 1);
  if (year < 1900 || year > 2099 || month < 1 || month > 12 || day < 1) return;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > lastDay) return;
  const part = (n: number) => String(n).padStart(2, "0");
  return {
    since: `${yyyy}-${part(month)}-${part(day)}`,
    until: `${yyyy}-${part(mm ? month : 12)}-${part(dd ? day : mm ? lastDay : 31)}`,
  };
}

export function planNaturalSearch(query: string, catalog: Photo[], confirmed?: Album["confirmedMetadata"]) {
  let text = query.trim();
  const filters: SearchFilter[] = [];
  for (;;) {
    const period = qualifier.exec(text);
    const named = explicit.exec(text);
    const name = named?.[2] ?? named?.[3];
    const camera = naturalCamera.exec(text);
    const weekend = /^周末(?:拍摄的|拍的|[，,]\s*|$)/u.exec(text);
    const dated = period && dateRange(period[1], period[2], period[3]);
    if (period && dated && !/\d{4}年/u.test(text.slice(period[0].length)) && !filters.some((f) => f.kind === "date")) {
      filters.push({ kind: "date", label: period[0].replace(/(?:拍摄的|拍的|[，,]\s*)$/u, ""), ...dated });
      text = text.slice(period[0].length).trim();
    } else if (named && name && normalized(name)) {
      const kind = named[1] === "相机" ? "camera" : "place";
      if (filters.some((f) => f.kind === kind)) break;
      filters.push({ kind, label: `${named[1]} · ${name.trim()}`, value: normalized(name) });
      text = text.slice(named[0].length).trim();
    } else if (camera && !filters.some((f) => f.kind === "camera")
      && catalog.some((p) => cameraNames(effectiveMetadata(p, confirmed?.[p.sha])).includes(normalized(camera[1])))) {
      filters.push({ kind: "camera", label: `相机 · ${camera[1].trim()}`, value: normalized(camera[1]) });
      text = text.slice(camera[0].length).trim();
    } else if (weekend && !filters.some((f) => f.kind === "weekend")) {
      filters.push({ kind: "weekend", label: "周末" });
      text = text.slice(weekend[0].length).trim();
    } else break;
  }
  const caution = visualNegation.test(text)
    ? "画面中的排除条件仍按原文排序，无法精确筛除。"
    : unresolvedMetadata.test(text) ? "部分条件未解析为筛选，已保留原文参与内容排序。" : "";
  return { text, filters, caution };
}

export function matchesSearchFilters(photo: Photo, tag: string | undefined, filters: SearchFilter[], confirmed?: ConfirmedMetadata) {
  const metadata = effectiveMetadata(photo, confirmed);
  const date = metadata.day;
  const day = calendarDate(date);
  return filters.every((filter) => {
    switch (filter.kind) {
      case "date": return !!(day && date && date >= filter.since && date <= filter.until);
      case "weekend": return !!(day && (day.getUTCDay() === 0 || day.getUTCDay() === 6));
      case "camera": return cameraNames(metadata).includes(filter.value);
      case "place": return !!tag && normalized(tag) === filter.value;
    }
  });
}
