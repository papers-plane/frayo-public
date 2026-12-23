import { useEffect, useRef, useState } from "react";
import { Picture } from "./catalog.tsx";
import { catalogId, displayed, move, editPhotos, layouts, type Album, type Photo, type Layout } from "./model.ts";
import { columnCount, editorialRows, justifiedRows } from "./rows.ts";
import { StoryEditor } from "./StoryEditor.tsx";
import { visibleStory } from "./story.ts";

const sections = ["页面设计", "照片编排", "故事章节", "外观细节"] as const;
export type DesignSection = (typeof sections)[number];
type Props = {
  section: DesignSection;
  switchSection: (section: DesignSection) => void;
  a: Album;
  map: Map<string, Photo>;
  save: (a: Album) => void;
  selected: string;
  select: (k: string) => void;
  trial?: Layout;
  tryLayout: (l?: Layout) => void;
};
export function Design({ a, map, save, selected, select, trial, tryLayout, section, switchSection }: Props) {
  const p = map.get(selected),
    e = a.edits[selected] ?? {},
    index = a.order.indexOf(selected);
  const layout = trial ?? a.layout;
  const activeSection = section === "故事章节" && layout !== "Story" ? "页面设计" : section;
  const photoOrder = a.layout === "Story"
    ? [...visibleStory(a, map).flatMap(chapter => chapter.keys), ...a.order.filter(key => a.edits[key]?.hidden)]
    : a.order;
  const [drag, setDrag] = useState<{ key: string; to: number }>();
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected, section, index]);
  function reorder(from: number, to: number) {
    if (from < 0 || from === to) return;
    select(a.order[from]);
    save({ ...a, order: move(a.order, from, to) });
  }
  return (
    <>
      <div className="design-tabs" data-story={layout === "Story"} role="group" aria-label="编排设置">
        {sections.filter(name => name !== "故事章节" || layout === "Story").map((name) => (
          <button key={name} aria-pressed={activeSection === name} onClick={() => switchSection(name)}>
            {name}
          </button>
        ))}
      </div>
      {trial && (
        <div className="note trial" role="status">
          <strong>正在试览 {trial} · 已应用 {a.layout}</strong>
          <div className="row">
            <button
              className="primary"
              onClick={() => {
                save({ ...a, layout: trial });
                tryLayout();
              }}
            >
              应用模板
            </button>
            <button onClick={() => tryLayout()}>取消</button>
          </div>
        </div>
      )}
      {activeSection === "页面设计" && (
        <>
          <h3>页面模板 · 已应用 {a.layout}</h3>
          <div className="choices">
            {layouts.map((l) => (
              <button
                key={l}
                aria-pressed={l === layout}
                onClick={() => tryLayout(l === a.layout ? undefined : l)}
              >
                {l}
              </button>
            ))}
          </div>
          <label>
            影集标题
            <input value={a.title} onChange={(ev) => save({ ...a, title: ev.target.value })} />
          </label>
          <label>
            描述
            <textarea value={a.description} onChange={(ev) => save({ ...a, description: ev.target.value })} />
          </label>

          <small>点击预览中的照片，调整封面、顺序和图注。</small>
        </>
      )}
      {activeSection === "外观细节" && (
        <>
          <label>
            间距 · {a.gap} px
            <input
              type="range"
              min={2}
              max={36}
              value={a.gap}
              onChange={(ev) => save({ ...a, gap: +ev.target.value })}
            />
          </label>
          {["Grid", "Masonry", "Justified"].includes(layout) && (
            <label>
              密度 · {a.columns} 列参考
              <input
                type="range"
                min={2}
                max={5}
                value={a.columns}
                onChange={(ev) => save({ ...a, columns: +ev.target.value })}
              />
            </label>
          )}

          <small>切换模板会保留照片设置。重点展示仅用于 Editorial 和 Story。</small>
        </>
      )}
      {activeSection === "故事章节" && (
        trial ? <p>应用 Story 后可编辑章节。</p> : <StoryEditor a={a} map={map} save={save} />
      )}
      {activeSection === "照片编排" && (
        <>
          <div className="row">
            <strong>网站顺序</strong>
            <small aria-live="polite">
              {a.layout === "Story" ? "在故事章节调整照片顺序" :
                drag && drag.to >= 0 ? "移至第 " + (drag.to + 1) + " 位" : "拖动缩略图排序"}
            </small>
          </div>
          <div
            className="strip order-strip"
            ref={strip}
            onDragLeave={(ev) => {
              if (!ev.currentTarget.contains(ev.relatedTarget as Node | null) && drag)
                setDrag({ ...drag, to: -1 });
            }}
          >
            {photoOrder.map((k, i) => (
              <button
                key={k}
                draggable={a.layout !== "Story"}
                aria-pressed={k === selected}
                data-dragging={drag?.key === k}
                data-drop={drag?.to === i && drag.key !== k}
                onDragStart={(ev) => {
                  ev.dataTransfer.effectAllowed = "move";
                  ev.dataTransfer.setData("application/x-frayo-position", k);
                  setDrag({ key: k, to: i });
                }}
                onDragOver={(ev) => {
                  if (!drag) return;
                  ev.preventDefault();
                  ev.dataTransfer.dropEffect = "move";
                  if (drag.to !== i) setDrag({ ...drag, to: i });
                }}
                onDragEnd={() => setDrag(undefined)}
                onDrop={(ev) => {
                  ev.preventDefault();
                  if (drag && ev.dataTransfer.getData("application/x-frayo-position") === drag.key)
                    reorder(a.order.indexOf(drag.key), i);
                  setDrag(undefined);
                }}
                onClick={() => select(k)}
              >
                <Picture library={catalogId(a)} p={map.get(k)!} />
                <small>
                  {i + 1} {a.edits[k]?.hidden ? "隐藏" : a.cover === k ? "封面" : ""}
                </small>
              </button>
            ))}
          </div>
          {p && index >= 0 ? (
            <div className="photo-properties">
              <div className="row">
                  <strong>
                  照片 {photoOrder.indexOf(selected) + 1} / {photoOrder.length}
                </strong>
                <small title={p.path}>{p.path.split(/[\\/]/).pop()}</small>
              </div>
              <div className="row">
                {a.layout !== "Story" && <>
                  <button disabled={!index} onClick={() => reorder(index, index - 1)}>前移</button>
                  <button disabled={index === a.order.length - 1} onClick={() => reorder(index, index + 1)}>后移</button>
                </>}
                <button
                  disabled={e.hidden}
                  aria-pressed={a.cover === selected}
                  onClick={() => save({ ...a, cover: selected })}
                >
                  {a.cover === selected ? "✓ 已设封面" : "设为封面"}
                </button>
                <button onClick={() => save(editPhotos(a, [p], { hidden: !e.hidden }))}>
                  {e.hidden ? "恢复展示" : "隐藏"}
                </button>
              </div>
              <label>
                图注
                <input
                  placeholder="为这张照片添加图注"
                  maxLength={240}
                  value={e.caption ?? ""}
                  onChange={(ev) => save(editPhotos(a, [p], { caption: ev.target.value }))}
                />
              </label>
              {(layout === "Grid" || (a.cover || displayed(a)[0]) === selected) && (
                <label>
                  展示焦点 · 垂直 {e.focus ?? 50}%
                  <input
                    type="range"
                    value={e.focus ?? 50}
                    onChange={(ev) => save(editPhotos(a, [p], { focus: +ev.target.value }))}
                  />
                </label>
              )}
              {["Editorial", "Story"].includes(layout) && (
                <button aria-pressed={!!e.wide} onClick={() => save(editPhotos(a, [p], { wide: !e.wide }))}>
                  重点展示
                </button>
              )}
            </div>
          ) : (
            <small>请先在选片工作台添加精选。</small>
          )}
          {a.layout !== "Story" && <div className="choices order-presets">
            <button onClick={() => save({ ...a, order: a.picks })}>恢复加入精选顺序</button>
            <button
              onClick={() =>
                save({
                  ...a,
                  order: [...a.order].sort((x, y) =>
                    (map.get(x)?.capturedAt || "9999").localeCompare(map.get(y)?.capturedAt || "9999"),
                  ),
                })
              }
            >
              按拍摄时间编排
            </button>
          </div>}
        </>
      )}
    </>
  );
}
// Adapt the ordered walls and chapter rhythm of Gallery design-preview d45d6d4 to local thumbnails.
export function Gallery({
  a,
  map,
  selected,
  select,
  narrow,
}: {
  a: Album;
  map: Map<string, Photo>;
  selected: string;
  select: (k: string) => void;
  narrow: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(640);
  useEffect(() => {
    const obs = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    obs.observe(ref.current!);
    return () => obs.disconnect();
  }, []);
  const chapters = a.layout === "Story" ? visibleStory(a, map) : [];
  const keys = a.layout === "Story" ? chapters.flatMap(chapter => chapter.keys) : displayed(a),
    cover = a.cover || keys[0],
    gap = a.gap;
  const columns = columnCount(width, a.columns);
  const card = (k: string, i: number, hero = false) => {
    const e = a.edits[k] ?? {},
      p = map.get(k)!;
    return (
      <button
        key={k}
        className={"print " + (hero ? "hero " : "") + (e.wide ? "wide" : "")}
        aria-pressed={selected === k}
        onClick={() => select(k)}
        title={"编辑第 " + (i + 1) + " 张"}
      >
        <Picture p={p} library={catalogId(a)} size={hero ? 1280 : 640} focus={e.focus} />
        {!hero && e.caption && <span>{e.caption}</span>}
      </button>
    );
  };
  const cards = keys.map((k, i) => card(k, i));
  function story() {
    const byKey = new Map(keys.map((key, i) => [key, cards[i]]));
    return chapters.map(chapter => (
      <section key={chapter.id}>
        <h3>{chapter.title}</h3>
        {chapter.text && <p>{chapter.text}</p>}
        {chapter.cover && card(chapter.cover, keys.indexOf(chapter.cover), true)}
        <div className="sequence">{chapter.keys.map(key => byKey.get(key))}</div>
      </section>
    ));
  }
  function editorial() {
    const portrait = keys.map(k => (map.get(k)?.height || 0) > (map.get(k)?.width || 0));
    return editorialRows(portrait).map(({start, end, kind}) => (
      <div key={start} className={"spread " + kind}>{cards.slice(start, end)}</div>
    ));
  }
  return (
    <div className={"paper " + (narrow ? "phone" : "")} ref={ref}>
      <div className="mast">
        <strong>{a.title}</strong>
        <small>{keys.length} PHOTOGRAPHS</small>
      </div>
      {cover && card(cover, keys.indexOf(cover), true)}
      {a.description && <p>{a.description}</p>}
      <div
        className={"wall " + a.layout}
        style={
          {
            gap,
            columnCount: a.layout === "Masonry" ? columns : undefined,
            gridTemplateColumns: a.layout === "Grid" ? "repeat(" + columns + ",minmax(0,1fr))" : undefined,
            "--space": gap + "px",
          } as React.CSSProperties
        }
      >
        {a.layout === "Justified"
          ? justifiedRows(
              keys.map((k) => {
                const p = map.get(k)!;
                return (p.width || 1) / (p.height || 1);
              }),
              width,
              Math.min(340, width / a.columns),
              gap,
            ).map((row) => (
              <div key={row.start} style={{ display: "flex", gap }}>
                {keys.slice(row.start, row.end).map((k, i) => {
                  const p = map.get(k)!;
                  return (
                    <div key={k} style={{ width: (row.height * (p.width || 1)) / (p.height || 1) }}>
                      {cards[row.start + i]}
                    </div>
                  );
                })}
              </div>
            ))
          : a.layout === "Editorial"
            ? editorial()
            : a.layout === "Story"
              ? story()
              : cards}
      </div>
    </div>
  );
}
