import places from "./assets/places.json";
import { useState } from "react";
import type { Criteria } from "./discovery.ts";

export function DiscoveryFilters({ apply }: { apply: (f: Criteria) => void }) {
  const [draft, setDraft] = useState<Criteria>({});
  const [city, setCity] = useState("");
  function text(key: keyof Criteria, label: string, type = "text") {
    return (
      <label key={key}>
        {label}
        <input
          type={type}
          value={String(draft[key] ?? "")}
          onChange={(e) => setDraft({ ...draft, [key]: e.target.value || undefined })}
        />
      </label>
    );
  }
  function number(key: keyof Criteria, label: string, max?: number) {
    return (
      <label key={key}>
        {label}
        <input
          type="number"
          min={0}
          max={max}
          value={String(draft[key] ?? "")}
          onChange={(e) =>
            setDraft({ ...draft, [key]: e.target.value === "" ? undefined : Number(e.target.value) })
          }
        />
      </label>
    );
  }
  function pick(key: "complete" | "gps", label: string) {
    return (
      <label>
        {label}
        <select
          value={String(draft[key] ?? "")}
          onChange={(e) =>
            setDraft({ ...draft, [key]: e.target.value === "" ? undefined : e.target.value === "true" })
          }
        >
          <option value="">全部</option>
          <option value="true">是</option>
          <option value="false">否</option>
        </select>
      </label>
    );
  }
  return (
    <details className="discover-filters">
      <summary>高级筛选</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply(draft);
        }}
      >
        {text("since", "日期自", "date")}
        {text("until", "日期至", "date")}
        <label>
          地点附近
          <select
            value={city}
            onChange={(e) => {
              const label = e.target.value;
              setCity(label);
              const p = places.find((item) => item.label === label);
              setDraft({
                ...draft,
                place: p
                  ? [
                      Math.max(-180, p.x - 0.5),
                      Math.max(-90, p.y - 0.5),
                      Math.min(180, p.x + 0.5),
                      Math.min(90, p.y + 0.5),
                    ]
                  : undefined,
              });
            }}
          >
            <option value="">全部地点</option>
            {places.map((p) => (
              <option key={p.label}>{p.label}</option>
            ))}
          </select>
        </label>
        {city && <small>使用本机地图权限，匹配城市中心经纬度各 ±0.5°。</small>}
        {text("make", "相机品牌")}
        {text("model", "相机型号")}
        {text("lens", "镜头型号")}
        <label>
          图片格式
          <select
            value={draft.format ?? ""}
            onChange={(e) => setDraft({ ...draft, format: e.target.value || undefined })}
          >
            <option value="">全部</option>
            {["JPEG", "PNG", "WEBP"].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        {number("minWidth", "最小宽度")}
        {number("maxWidth", "最大宽度")}
        {number("minHeight", "最小高度")}
        {number("maxHeight", "最大高度")}
        {number("stars", "星级", 5)}
        <label>
          人工审核
          <select
            value={draft.flag ?? ""}
            onChange={(e) => setDraft({ ...draft, flag: e.target.value || undefined })}
          >
            <option value="">全部</option>
            <option value="unmarked">未标记</option>
            <option value="keep">保留</option>
            <option value="reject">拒绝</option>
          </select>
        </label>
        {text("tag", "标签")}
        {text("topic", "专题")}
        {pick("gps", "包含 GPS")}
        {pick("complete", "核心 EXIF 齐全")}
        <small>核心 EXIF 包括拍摄时间、相机型号、镜头、ISO、光圈和快门。地点可在地图中点选。</small>
        <button>应用筛选</button>
        <button
          type="button"
          onClick={() => {
            setDraft({});
            setCity("");
            apply({});
          }}
        >
          清空筛选
        </button>
      </form>
    </details>
  );
}
