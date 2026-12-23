import { useState } from "react";
import { useQuery, type Catalog, type Criteria } from "./discovery.ts";

interface Dates {
  groups: [string, number][];
  previous: string | null;
  next: string | null;
}
export function Timeline({
  catalog,
  filter,
  day,
  select,
  refresh,
}: {
  catalog: Catalog;
  filter: Criteria;
  day: string;
  select: (day: string) => void;
  refresh: number;
}) {
  const [prefix, setPrefix] = useState("");
  const { data, error } = useQuery<Dates>(catalog, { kind: "dates", filter, prefix, day }, refresh);
  function open(value: string) {
    if (value.length === 10) {
      setPrefix(value.slice(0, 7));
      select(value);
    } else {
      setPrefix(value);
      select("");
    }
  }
  return (
    <section className="date-browser" aria-label="时间线日期">
      <div className="review-tools">
        <button onClick={() => open("")}>年份</button>
        {prefix && <button onClick={() => open(prefix.slice(0, 4))}>{prefix.slice(0, 4)} 年</button>}
        {prefix.length === 7 && <strong>{prefix}</strong>}
        <label>
          跳转年月{" "}
          <input
            type="month"
            value={prefix.length === 7 ? prefix : ""}
            onChange={(e) => open(e.target.value)}
          />
        </label>
      </div>
      <div className="review-tools date-groups">
        {data?.groups.map(([key, n]) => (
          <button key={key} aria-pressed={key === day} onClick={() => open(key)}>
            {key} · {n} 张
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {data && !data.groups.length && <p>当前范围没有可用日期。</p>}
      {day && (
        <div className="review-tools">
          <button disabled={!data?.previous} onClick={() => data?.previous && open(data.previous)}>
            上一个有照片的日期
          </button>
          <strong>{day}</strong>
          <button disabled={!data?.next} onClick={() => data?.next && open(data.next)}>
            下一个有照片的日期
          </button>
        </div>
      )}
    </section>
  );
}
