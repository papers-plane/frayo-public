import { useState } from "react";
import { query, useQuery, type Bounds, type Catalog, type Criteria } from "./discovery.ts";
import world from "./assets/world-land.svg";

type Cell = { x: number; y: number; count: number };
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
export function PlaceMap({
  catalog,
  filter,
  selected,
  select,
  refresh,
}: {
  catalog: Catalog;
  filter: Criteria;
  selected: Bounds | null;
  select: (b: Bounds | null) => void;
  refresh: number;
}) {
  const [generation, setGeneration] = useState(0);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState("");
  const permission = useQuery<boolean>(catalog, { kind: "privacy" }, generation);
  const visible = permission.data === true && !changing;
  const [view, setView] = useState({ cx: 0, cy: 0, level: 0 });
  const scale = 2 ** view.level,
    width = 360 / scale,
    height = 180 / scale,
    cell = 22.5 / scale;
  const bounds: Bounds = [
    view.cx - width / 2,
    view.cy - height / 2,
    view.cx + width / 2,
    view.cy + height / 2,
  ];
  const groups = useQuery<Cell[]>(
    catalog,
    visible ? { kind: "cells", filter: { ...filter, bounds }, level: view.level } : null,
    refresh,
  );
  function move(cx: number, cy: number, level: number) {
    const halfW = 180 / 2 ** level,
      halfH = 90 / 2 ** level;
    setView({ cx: clamp(cx, -180 + halfW, 180 - halfW), cy: clamp(cy, -90 + halfH, 90 - halfH), level });
    select(null);
  }
  function zoom(by: number) {
    move(
      selected ? (selected[0] + selected[2]) / 2 : view.cx,
      selected ? (selected[1] + selected[3]) / 2 : view.cy,
      clamp(view.level + by, 0, 8),
    );
  }
  async function change() {
    select(null);
    setChanging(true);
    setError("");
    try {
      await query(catalog, { kind: "setPrivacy", enabled: !visible });
      setGeneration((n) => n + 1);
    } catch (e) {
      setError(String(e));
    } finally {
      setChanging(false);
    }
  }
  return (
    <section className="place-map" aria-label="离线照片地图">
      <div className="review-tools">
        <button disabled={permission.data === undefined || changing} onClick={() => void change()}>
          {visible ? "隐藏本图库地点" : "在本机显示本图库地点"}
        </button>
        {visible && (
          <>
            <button disabled={view.level >= 8} onClick={() => zoom(1)}>
              放大
            </button>
            <button disabled={!view.level} onClick={() => zoom(-1)}>
              缩小
            </button>
            {(
              [
                ["向西", -1, 0],
                ["向东", 1, 0],
                ["向北", 0, 1],
                ["向南", 0, -1],
              ] as const
            ).map(([label, x, y]) => (
              <button
                key={label}
                disabled={!view.level}
                onClick={() => move(view.cx + (x * width) / 2, view.cy + (y * height) / 2, view.level)}
              >
                {label}
              </button>
            ))}
          </>
        )}
      </div>
      {(error || permission.error || groups.error) && (
        <p role="alert">{error || permission.error || groups.error}</p>
      )}
      {visible && (
        <>
          <svg viewBox={`${bounds[0] + 180} ${90 - bounds[3]} ${width} ${height}`} aria-label="地点聚合图">
            <image href={world} width="360" height="180" />
            {groups.data?.map(({ x, y, count }) => {
              const w = x * cell - 180,
                s = y * cell - 90;
              const b: Bounds = [
                Math.max(w, bounds[0]),
                Math.max(s, bounds[1]),
                Math.min(w + cell, bounds[2]),
                Math.min(s + cell, bounds[3]),
              ];
              const cx = 180 + (b[0] + b[2]) / 2,
                cy = 90 - (b[1] + b[3]) / 2;
              return (
                <g
                  key={x + "," + y}
                  role="button"
                  tabIndex={0}
                  aria-label={`经度 ${w} 纬度 ${s} · ${count} 张`}
                  onClick={() => select(b)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      select(b);
                    }
                  }}
                >
                  <circle
                    cx={cx}
                    cy={cy}
                    r={cell * 0.42}
                    fill={selected?.[0] === b[0] && selected?.[1] === b[1] ? "#974d22" : "#254a6c"}
                    stroke="#ccdbea"
                    strokeWidth={cell * 0.045}
                  />
                  <text
                    x={cx}
                    y={cy}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="white"
                    fontSize={cell * (count > 999 ? 0.23 : 0.34)}
                  >
                    {count}
                  </text>
                </g>
              );
            })}
          </svg>
          <small>离线陆地底图 · Natural Earth。数字为区域内的照片数，点选可查看照片。</small>
          {groups.data?.length === 0 && <p>此范围内没有带有效 GPS 的照片。</p>}
          {selected && (
            <p>
              已选范围：经度 {selected[0].toFixed(2)} 至 {selected[2].toFixed(2)}，纬度{" "}
              {selected[1].toFixed(2)} 至 {selected[3].toFixed(2)}。
            </p>
          )}
        </>
      )}
    </section>
  );
}
