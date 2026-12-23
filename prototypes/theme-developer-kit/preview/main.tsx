import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import {
  gallery,
  manifest,
  parse,
  viewport,
  maxBytes,
  unpack,
  type ThemeManifest,
  type Phase,
  type Photo,
} from "../sdk/index.ts";
import { PublishedTiles } from "../components/PublishedTiles";
import { PhotoDetail } from "../components/PhotoDetail";
import type { Photo as Tile } from "../components/api";
import starter from "../starter-template/theme.json?raw";
import night from "../examples/night.json?raw";
import hills from "../demo-data/Editorial.json";
import lines from "../demo-data/Grid.json";
import "../components/styles.css";
import "./studio.css";
import { phasePublication, phaseThemes } from "./phase-fixtures";
import { phaseSections, type ThemeV2 } from "../sdk/phase01";

const allowed = new Set(
  [
    ...Array.from(
      { length: 17 },
      (_, i) => "Editorial" + String(i).padStart(2, "0"),
    ),
    ...Array.from(
      { length: 19 },
      (_, i) => "Grid" + String(i).padStart(2, "0"),
    ),
  ].map((n) => "/plates/" + n + ".webp"),
);
const library = [gallery(hills, allowed), gallery(lines, allowed)];
const query = new URLSearchParams(location.search);
const notify = (phase: Phase, message = "") =>
  window.parent.postMessage(
    { phase, message, view: viewport(innerWidth) },
    location.origin,
  );
function tile(p: Photo): Tile {
  const { id, caption, focus, wide, url, width, height } = p;
  return {
    id,
    caption,
    focus,
    wide,
    tags: [],
    renditions: { display: { url, width, height } },
  };
}
function Canvas({ theme, phase }: { theme: ThemeManifest; phase?: ThemeV2 }) {
  const source = library[query.get("data") === "1" ? 1 : 0];
  const publication = phase && phasePublication(source, allowed);
  const g = publication?.gallery ?? source;
  const [view, setView] = useState(() => viewport(innerWidth));
  const [hash, setHash] = useState(location.hash);
  const cover = g.photos.find((p) => p.id === g.coverId)!;
  const parts = phaseSections(g, theme, publication?.overrides);
  const c = theme.config;
  const publishedPage = publication && !g.chapters.length ? g.display : undefined;
  const hero = phase?.hero[view.mode];
  const current = hash.startsWith("#view-")
    ? g.photos.find((p) => p.id === hash.slice(6))
    : undefined;
  const currentTile = current ? tile(current) : undefined;
  useEffect(() => {
    const resize = () => {
      setView(viewport(innerWidth));
      notify("resize");
    };
    const navigate = () => setHash(location.hash);
    const dispose = () => notify("dispose");
    addEventListener("hashchange", navigate);
    addEventListener("resize", resize);
    addEventListener("pagehide", dispose);
    notify("ready", theme.name + " · " + theme.version);
    return () => {
      removeEventListener("hashchange", navigate);
      removeEventListener("resize", resize);
      removeEventListener("pagehide", dispose);
      dispose();
    };
  }, [theme]);
  useEffect(() => {
    if (current) scrollTo(0, 0);
    else if (hash.startsWith("#photo-"))
      document
        .getElementById(hash.slice(1))
        ?.scrollIntoView({ block: "center" });
  }, [hash, current]);
  const style = {
    "--paper": c.paper,
    "--ink": c.ink,
    "--subdued": c.ink,
    "--accent": c.accent,
    "--rule": "color-mix(in srgb, currentColor 22%, transparent)",
    "--face": c.font === "serif" ? "var(--serif)" : "system-ui",
    "--scale": c.titleScale + "vw",
    "--chapter": c.chapterSpace + "px",
    textAlign: c.align,
  } as React.CSSProperties;
  const open = (p: { id: string }) => {
    location.hash = "view-" + p.id;
  };
  return (
    <div className="book" style={style} data-mode={view.mode} data-api={phase ? "2" : "1"}>
      <main id="top" style={{ maxWidth: c.maxWidth }}>
        {current && currentTile ? (
          <PhotoDetail
            key={current.id}
            site=""
            gallery=""
            label={g.title}
            photo={{
              ...currentTile,
              ...(phase ? { renditions: { ...currentTile.renditions, full: {
                url: current.url.replace("/plates/", "/plates/full-"), width: current.width * 2, height: current.height * 2,
              } } } : {}),
              previous: g.photos[current.order - 1]?.id ?? null,
              next: g.photos[current.order + 1]?.id ?? null,
            }}
          />
        ) : (
          <>
            <nav>
              <a href="#top">{theme.name}</a>
              <span>
                {g.photos.length} 帧　/　{theme.author}
              </span>
            </nav>
            <header className={hero?.composition ?? c.hero} data-screen={hero?.screen}>
              <div>
                <small>PHOTOGRAPHIC SERIES</small>
                <h1>{g.title}</h1>
                <p>{g.description}</p>
              </div>
              <button
                className="cover"
                id={"photo-" + cover.id}
                onClick={() => open(cover)}
              >
                <img
                  src={cover.url}
                  alt={cover.caption || g.title}
                  width={cover.width}
                  height={cover.height}
                />
              </button>
            </header>
            <nav className="index">
              {c.nav === "chapters" && g.chapters.length ? (
                parts.map((ch, i) => (
                  <a key={ch.start} href={"#chapter-" + i}>
                    {ch.title} ↓
                  </a>
                ))
              ) : (
                <a href="#chapter-0">浏览照片 ↓</a>
              )}
            </nav>
            {parts.map((ch, i) => (
              <section key={ch.start} id={"chapter-" + i} data-layout={publishedPage?.templateId ?? ch.layout}>
                {ch.title && (
                  <div className="note">
                    {c.showNumbers && (
                      <small>
                        CHAPTER　/　{String(i + 1).padStart(2, "0")}
                      </small>
                    )}
                    <h2>{ch.title}</h2>
                    <p>{ch.text}</p>
                  </div>
                )}
                {ch.cover && <button className="cover chapter-cover" onClick={() => open(ch.cover!)}>
                  <img src={ch.cover.url} alt={ch.cover.caption || ch.title} width={ch.cover.width} height={ch.cover.height} />
                </button>}
                <PublishedTiles
                  page={{
                    templateId: publishedPage?.templateId ?? ch.layout,
                    gap: publishedPage?.gap ?? c.gap,
                    columns:
                      view.mode === "mobile" ? c.mobileColumns : (publishedPage?.columns ?? c.columns),
                    coverPhotoId: g.coverId,
                  }}
                  sequence={"sequence-" + i}
                  offset={ch.start - 1}
                  photos={ch.photos.map(tile)}
                  open={open}
                />
              </section>
            ))}
            <footer>
              <span>
                {g.title}　/　{theme.name}
              </span>
              <a href="#top">返回顶部 ↑</a>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
function Frame() {
  const [theme, setTheme] = useState<ThemeManifest>();
  const [error, fail] = useState("");
  const key = query.get("theme") ?? "";
  const phase = /^phase-[0-3]$/.test(key) ? phaseThemes[Number(key.at(-1))] : undefined;
  const legacy = /^legacy-[0-3]$/.test(key) ? phaseThemes[Number(key.at(-1))].base : undefined;
  useEffect(() => {
    if (phase || legacy) return;
    function accept(raw: string) {
      try {
        setTheme(manifest(parse(raw)));
        fail("");
      } catch (e) {
        setTheme(undefined);
        fail(String(e));
        notify("error", String(e));
      }
    }
    function receive(e: MessageEvent) {
      if (
        e.origin === location.origin &&
        e.source === parent &&
        typeof e.data === "string"
      )
        accept(e.data);
    }
    addEventListener("message", receive);
    notify("mount");
    if (query.get("theme") !== "import")
      accept(query.get("theme") === "night" ? night : starter);
    return () => removeEventListener("message", receive);
  }, [phase, legacy]);
  const resolved = phase?.base ?? legacy ?? theme;
  return resolved ? (
    <Canvas theme={resolved} phase={phase} />
  ) : (
    <p role="alert">{error || "等待导入…"}</p>
  );
}
function Studio() {
  const [mobile, setMobile] = useState(false);
  const [data, choose] = useState(0);
  const [source, change] = useState("starter");
  const [custom, load] = useState("");
  const [status, report] = useState("");
  const [width, measure] = useState(0);
  useEffect(() => {
    function receive(e: MessageEvent) {
      const frame = document.querySelector("iframe")?.contentWindow;
      if (
        e.origin !== location.origin ||
        e.source !== frame ||
        !frame ||
        !e.data
      )
        return;
      if (e.data.phase === "mount" && source === "import")
        frame.postMessage(custom, location.origin);
      if (e.data.phase === "ready" || e.data.phase === "error")
        report(e.data.message);
      if (e.data.view) measure(e.data.view.width);
    }
    addEventListener("message", receive);
    return () => removeEventListener("message", receive);
  }, [source, custom]);
  async function upload(file: File) {
    try {
      if (!file.name.endsWith(".frayo-theme") || file.size > maxBytes)
        throw Error("仅接受 16 KiB 内的 .frayo-theme");
      const theme = await unpack(await file.text());
      report(theme.name + " · " + theme.version);
      load(JSON.stringify(theme));
      change("import");
    } catch (e) {
      report("拒绝导入 · " + String(e));
    }
  }
  return (
    <div className="studio">
      <div className="tools">
        <b>
          FRAYO　<span>Theme Studio</span>
        </b>
        <select
          aria-label="主题"
          value={source}
          onChange={(e) => change(e.target.value)}
        >
          <option value="starter">Starter</option>
          <option value="night">After Dark</option>
          <optgroup label="API 2.0 · Phase 01">
            {phaseThemes.map(({ base }, index) => <option key={base.id} value={"phase-" + index}>{base.name}</option>)}
          </optgroup>
          <optgroup label="API 1.0 · 归档原版">
            {phaseThemes.map(({ base }, index) => <option key={base.id} value={"legacy-" + index}>{base.name}</option>)}
          </optgroup>
          {custom && <option value="import">导入的主题</option>}
        </select>
        <select
          aria-label="摄影集"
          value={data}
          onChange={(e) => choose(+e.target.value)}
        >
          {library.map((g, i) => (
            <option key={i} value={i}>
              {g.title}
            </option>
          ))}
        </select>
        <button aria-pressed={!mobile} onClick={() => setMobile(false)}>
          桌面
        </button>
        <button aria-pressed={mobile} onClick={() => setMobile(true)}>
          手机
        </button>
        <label>
          导入主题包
          <input
            type="file"
            accept=".frayo-theme"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void upload(f);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      <div className="stage">
        <iframe
          title="主题预览"
          key={source + custom + data}
          className={mobile ? "phone" : ""}
          src={"/?canvas&theme=" + source + "&data=" + data}
        />
      </div>
      <output>
        {status}　/　{width}px　·　API {source.startsWith("phase-") ? "2.0" : "1.0"}　·　本地演示
      </output>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  query.has("canvas") ? <Frame /> : <Studio />,
);
