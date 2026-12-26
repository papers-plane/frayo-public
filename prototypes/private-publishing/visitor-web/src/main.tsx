import { columnCount, editorialRows, justifiedRows } from "./rows";
import { createRoot } from "react-dom/client";
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormEvent } from "react";
import { read, VisitorError } from "./api";
import type { Card, Cards, Gallery, Page, Photo, PhotoView, Site, SiteView } from "./api";
import { galleryUrl, home, parseRoute, photoUrl, returnUrl, siteUrl } from "./routes";
import { Thumbnail } from "./Thumbnail";
import { ThumbHashCanvas } from "./ThumbHashCanvas";
import { resolveTheme } from "./theme";
import { validColor, type PublicationTheme } from "./publicationTheme";
import type { EnabledLayout as Layout } from "./theme";
import "./styles.css";

const route = parseRoute(location.pathname);
const PhotoDetail = lazy(() => import("./PhotoDetail").then(module => ({ default: module.PhotoDetail })));
const signIn = () => home + "sign-in?return=" + encodeURIComponent(location.pathname);
type Data<T> = { value?: T; error?: Error };

function useData<T>(path: string | undefined, refresh = 0) {
  const [state, setState] = useState<Data<T>>({});
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    setState({});
    read<T>(path, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setState({ value });
    }).catch(error => {
      if (!controller.signal.aborted) setState({ error });
    });
    return () => controller.abort();
  }, [path, refresh]);
  return state;
}

function Loading() {
  return <p className="notice" role="status">正在加载作品…</p>;
}

function Empty({ retry }: { retry?: () => void }) {
  return <section className="notice">
    <h1>暂时无法浏览</h1>
    <p>请稍后重试，或登录后查看你有权访问的作品。</p>
    <div className="actions">
      {retry && <button onClick={retry}>重新加载</button>}
      <a href={home}>返回首页</a>
      <a href={signIn()}>登录</a>
    </div>
  </section>;
}

function Header({ site, account }: { site?: string; account?: string }) {
  const [error, setError] = useState(false);
  async function logout() {
    try {
      await read("/session", { method: "DELETE" });
      location.replace(home);
    } catch {
      setError(true);
    }
  }
  return <header className="masthead">
    <a className="wordmark" href={home} aria-label="FRAYO Gallery 首页">FRAYO<span> / </span><small>Gallery</small></a>
    <nav aria-label="网站导航">
      {site && <a href={siteUrl(site)}>专题</a>}
      {account ? <button onClick={() => void logout()}>退出</button> : <a href={signIn()}>登录</a>}
    </nav>
    {error && <span role="alert">退出失败，请重试。</span>}
  </header>;
}

function SiteIndex() {
  const [refresh, setRefresh] = useState(0);
  const sites = useData<Site[]>("/sites", refresh);
  return <>
    <section className="intro home-intro">
      <h1>FRAYO Gallery</h1>
      <p>在照片里停留片刻。</p>
    </section>
    {sites.error ? <Empty retry={() => setRefresh(refresh + 1)} /> : !sites.value ? <Loading /> :
      <section className="site-list" aria-label="摄影站点">
        {sites.value.map(site => <a key={site.id} href={siteUrl(site.id)}>
          <h2>{site.name || "摄影作品"}</h2>
          {site.description && <p>{site.description}</p>}
          <span aria-hidden="true">↗</span>
        </a>)}
        {!sites.value.length && <p>当前没有可浏览的摄影站点。</p>}
      </section>}
  </>;
}

function FolioCard({ site, card, featured }: { site: string; card: Card; featured?: boolean }) {
  const title = card.name || card.slug;
  const rendition = card.cover?.thumbnail ?? card.cover?.src;
  const [preview, setPreview] = useState<string>();
  const upgrade = featured && card.cover?.thumbnail && rendition?.url === preview ? card.cover.src : undefined;
  return <a className={featured ? "folio-card featured" : "folio-card"} href={galleryUrl(site, card.id)}>
    <figure style={rendition ? {aspectRatio: rendition.width / rendition.height} : undefined}>
      {rendition
        ? <Thumbnail key={rendition.url} source={rendition} alt={card.cover?.alt ?? ""} thumbHash={card.cover?.thumbHash} priority={featured}
            onReady={() => { if (featured && matchMedia("(min-width: 900px)").matches) setPreview(rendition.url); }} />
        : <div className="cover-empty" aria-hidden="true" />}
      {upgrade && <div className="featured-cover-upgrade" aria-hidden="true">
        <Thumbnail key={upgrade.url} source={upgrade} alt="" />
      </div>}
    </figure>
    <div className="folio-copy">
      <h2>{title}</h2>
      {card.description && <p>{card.description}</p>}
      <span className="folio-arrow" aria-hidden="true">↗</span>
    </div>
  </a>;
}

function SitePage({ site, data, reloadSite }: { site: string; data: Data<SiteView>; reloadSite: () => void }) {
  const path = "/sites/" + site;
  const [refresh, setRefresh] = useState(0);
  const first = useData<Cards>(path + "/galleries", refresh);
  const [more, setMore] = useState<Cards>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const cards = [...(first.value?.items ?? []), ...(more?.items ?? [])];
  const next = more ? more.next : first.value?.next;
  const hasDirectory = cards.length > 1 || next != null;

  useEffect(() => {
    if (!first.value || location.hash !== "#collections") return;
    const directory = document.getElementById("collections");
    directory?.focus({ preventScroll: true });
    directory?.scrollIntoView({ block: "start" });
  }, [first.value]);

  function reset() {
    setMore(undefined);
    setError(false);
    setRefresh(value => value + 1);
    reloadSite();
  }

  async function loadMore() {
    if (!next || pending) return;
    setPending(true);
    setError(false);
    try {
      const result = await read<Cards>(path + "/galleries?" + new URLSearchParams({
        after_position: String(next.position), after_id: next.id,
      }));
      setMore({ items: [...(more?.items ?? []), ...result.items], next: result.next });
    } catch (cause) {
      if (cause instanceof VisitorError && cause.status === 404) reset();
      else setError(true);
    } finally {
      setPending(false);
    }
  }

  if (data.error) return <Empty retry={reset} />;
  if (!data.value) return <Loading />;
  return <>
    <section className="intro site-intro">
      <h1>{data.value.name || "摄影作品"}</h1>
      {data.value.description && <p>{data.value.description}</p>}
      {hasDirectory
        ? <a className="text-link" href="#collections">浏览专题 <span aria-hidden="true">↓</span></a>
        : cards[0] && <a className="text-link" href={galleryUrl(site, cards[0].id)}>浏览作品 <span aria-hidden="true">↘</span></a>}
    </section>
    {first.error ? <Empty retry={reset} /> : !first.value ? <Loading /> : <section id="collections" tabIndex={-1} className="folio" aria-label="摄影专题">
      {cards.map((card, index) => <FolioCard key={card.id} site={site} card={card} featured={index === 0} />)}
      {!cards.length && <p>当前没有可浏览的专题。</p>}
    </section>}
    {error && <p role="alert">无法加载更多专题。</p>}
    {next && <button className="load-more" disabled={pending} onClick={() => void loadMore()}>
      {pending ? "正在加载…" : "更多专题"}
    </button>}
  </>;
}

function PhotoTiles({ site, gallery, photos, layout }: { site: string; gallery: string; photos: Photo[]; layout: Layout }) {
  const grid = useRef<HTMLDivElement>(null);
  const [column, setColumn] = useState(250);
  useEffect(() => {
    if (!grid.current) return;
    const element = grid.current;
    const resize = () => {
      const cols = getComputedStyle(element).gridTemplateColumns.split(" ");
      if (cols[0]) setColumn(parseFloat(cols[0]));
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    return () => observer.disconnect();
  }, [layout]);
  return <div ref={grid} className={"photos " + layout} aria-label="专题照片">
    {photos.map((photo, index) => {
      const rendition = photo.renditions.thumbnail ?? photo.renditions.display;
      const estimated = column * rendition.height / rendition.width;
      return <a key={photo.id} id={"photo-" + photo.id} href={photoUrl(site, gallery, photo.id)}
        aria-label={photo.caption || "查看照片 " + (index + 1)}
        style={layout === "masonry" ? { gridRowEnd: "span " + Math.ceil((estimated + 15) / 5) } : undefined}>
        <Thumbnail key={rendition.url} source={rendition} alt={photo.caption} thumbHash={photo.thumbHash} priority={index < 2} />
        {photo.caption && <span className="tile-title">{photo.caption}</span>}
      </a>;
    })}
  </div>;
}

function PublishedTiles({page, site, gallery, photos, sequence = "sequence", offset = 0, narrowColumns}: {
  page: NonNullable<Gallery["page"]>; site: string; gallery: string; photos: Photo[];
  sequence?: string; offset?: number; narrowColumns?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(640);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => resize(entry.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const ratios = photos.map(({renditions: {display: p}}) => p.width / p.height);
  const cards = photos.map((p, i) => {
      const src = p.renditions.display;
      return <a key={p.id} id={"photo-" + p.id} href={photoUrl(site, gallery, p.id)}
        className={p.wide ? "wide" : ""} aria-label={p.caption || "照片 " + (i + 1)}
        style={{"--focus": (p.focus ?? 50) + "%", "--ratio": src.width / src.height} as React.CSSProperties}>
        <Thumbnail key={src.url} source={src} alt={p.caption} thumbHash={p.thumbHash} priority={i < 2} />
        {p.caption && <span className="print-caption"><i>{String(offset+i+1).padStart(2,"0")}</i>{p.caption}</span>}
      </a>;
  });
  const {gap, columns, templateId} = page;
  return <div id={sequence} tabIndex={sequence === "sequence" ? -1 : undefined} ref={ref} className={"version-wall " + templateId}
    style={{"--spacing": gap + "px", "--cols": narrowColumns ?? columnCount(width, columns)} as React.CSSProperties}>
    {templateId === "Editorial"
      ? editorialRows(ratios.map(r => r < 1)).map(({start, end, kind}) =>
        <div key={start} className={"spread " + kind}
          style={{"--proportions": ratios.slice(start,end).map(n => "minmax(0,"+n+"fr)").join(" ")} as React.CSSProperties}>{cards.slice(start, end)}</div>)
      : templateId === "Justified"
        ? justifiedRows(ratios, width, Math.min(340, width / columns), gap).map(({start, end, height}) =>
          <div key={start} style={{display:"flex", gap}}>
            {cards.slice(start, end).map((card, i) =>
              <div key={card.key} style={{width:height * ratios[start+i]}}>{card}</div>)}
          </div>)
        : cards}
  </div>;
}

function PublicationCover({ cover, focus, lazy = false }: {
  cover: NonNullable<Gallery["cover"]>; focus: number; lazy?: boolean;
}) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  return <div className="version-cover-frame" data-state={state}>
    {state !== "failed" && <ThumbHashCanvas className="version-cover-placeholder" thumbHash={cover.thumbHash} />}
    <img width={cover.src.width} height={cover.src.height} loading={lazy ? "lazy" : undefined}
      fetchPriority={lazy ? "low" : "high"} className="version-cover"
      style={{ objectPosition: `50% ${focus}%` }} src={cover.src.url} alt={cover.alt}
      onLoad={() => setState("ready")} onError={() => setState("failed")} />
    {state === "failed" && <span className="thumbnail-unavailable" role="img" aria-label={cover.alt || "图片暂不可用"}>
      图片暂不可用
    </span>}
  </div>;
}

function ThemedPublication({ theme, value, site, gallery, items }: {
  theme: PublicationTheme; value: Gallery; site: string; gallery: string; items: Photo[];
}) {
  const [narrow, setNarrow] = useState(() => matchMedia("(max-width: 760px)").matches);
  useEffect(() => {
    const mode = matchMedia("(max-width: 760px)");
    const update = () => setNarrow(mode.matches);
    mode.addEventListener("change", update);
    return () => mode.removeEventListener("change", update);
  }, []);
  const { definition, chapters } = theme;
  const { config } = definition;
  const { page, cover } = value;
  if (!page) return null;
  const hero = definition.hero?.[narrow ? "mobile" : "desktop"];
  const byId = new Map(items.map(photo => [photo.id, photo]));
  const skin = {
    "--paper": validColor(config.paper, "#f9f7f1"), "--ink": validColor(config.ink, "#151611"),
    "--accent": validColor(config.accent, "#44574b"), "--chapter-space": `${config.chapterSpace}px`,
    "--hero-scale": `${config.titleScale}vw`, maxWidth: `${config.maxWidth}px`,
    textAlign: config.align, fontFamily: config.font === "serif" ? "Georgia, serif" : "system-ui, sans-serif",
  } as React.CSSProperties;
  let offset = 0;
  return <article className="publication-theme" data-publication-theme={definition.id} data-theme-version={definition.version} style={skin}>
    <header className="publication-hero" data-composition={hero?.composition ?? config.hero} data-screen={hero?.screen ?? "legacy"}>
      <section className="intro gallery-intro">
        <a className="text-link" href={siteUrl(site)}>← 专题</a>
        <h1>{value.name}</h1>
        {value.description && <p>{value.description}</p>}
      </section>
      {cover && <PublicationCover key={cover.src.url} cover={cover} focus={byId.get(page.coverPhotoId)?.focus ?? 50} />}
    </header>
    <nav className="series-index" aria-label="作品目录">
      {chapters.length && config.nav === "chapters" ? chapters.map((chapter, index) =>
        <a key={index} href={"#publication-chapter-" + index}>{chapter.title} ↓</a>)
        : <a href="#sequence">浏览作品 ↓</a>}
    </nav>
    {chapters.length ? <div id="sequence" tabIndex={-1}>{chapters.map((chapter, index) => {
      const chapterItems = chapter.itemIds.flatMap(id => byId.get(id) ?? []);
      const chapterCover = chapter.coverId ? byId.get(chapter.coverId) : undefined;
      const start = offset;
      offset += chapter.itemIds.length;
      return <section id={"publication-chapter-" + index} tabIndex={-1} className="publication-chapter"
        data-publication-chapter={chapter.layout} key={index}>
        <h2>{config.showNumbers ? `${String(index + 1).padStart(2, "0")} · ` : ""}{chapter.title}</h2>
        {chapter.text && <p>{chapter.text}</p>}
        {chapterCover && <a className="chapter-cover-link" href={photoUrl(site, gallery, chapterCover.id)}>
          <PublicationCover key={chapterCover.renditions.display.url} focus={chapterCover.focus ?? 50} lazy
            cover={{ src: chapterCover.renditions.display, alt: chapterCover.caption || chapter.title, thumbHash: chapterCover.thumbHash }} />
        </a>}
        {chapterItems.length > 0 && <PublishedTiles page={{ ...page, columns: config.columns, gap: config.gap, templateId: chapter.layout }}
          sequence={"chapter-photos-" + index} site={site} gallery={gallery} photos={chapterItems} offset={start}
          narrowColumns={narrow ? config.mobileColumns : undefined} />}
      </section>;
    })}</div> : <PublishedTiles page={definition.apiMajor === 1 ? { ...page, columns: config.columns,
      gap: config.gap, templateId: config.layouts[0] ?? page.templateId } : page}
      site={site} gallery={gallery} photos={items} narrowColumns={narrow ? config.mobileColumns : undefined} />}
  </article>;
}

function GalleryPage({ site, gallery, photo, fallbackLayout }: { site: string; gallery: string; photo?: string; fallbackLayout: Layout }) {
  const root = "/sites/" + site + "/galleries/" + gallery;
  const [refresh, setRefresh] = useState(0);
  const current = useData<Gallery>(photo ? root : root + "?include_items=true", refresh);
  const revision = current.value?.revision;
  const first = useData<Page>(revision !== undefined && !photo && !current.value?.firstPage
    ? root + "/items?revision=" + revision : undefined, refresh);
  const firstPage = current.value?.firstPage ?? first.value;
  const detail = useData<PhotoView>(revision !== undefined && photo ? root + "/items/" + photo + "?revision=" + revision : undefined, refresh);
  const [more, setMore] = useState<Page>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [fragment, setFragment] = useState(() => location.hash);
  const restored = useRef("");
  const [preferredLayout, setLayout] = useState<Layout | null>(() => {
    const saved = localStorage.getItem("frayo-gallery-layout");
    return saved === "grid" || saved === "masonry" ? saved : null;
  });
  const layout = preferredLayout ?? fallbackLayout;

  function reset() {
    setMore(undefined);
    setError(false);
    setRefresh(value => value + 1);
  }

  function switchLayout(next: Layout) {
    setLayout(next);
    localStorage.setItem("frayo-gallery-layout", next);
  }

  const cursor = more ? more.next : firstPage?.next;
  const chapters = current.value?.publicationTheme?.chapters;
  async function loadMore() {
    if (revision === undefined || cursor == null || pending) return;
    setPending(true);
    setError(false);
    try {
      const result = await read<Page>(root + "/items?" + new URLSearchParams({
        revision: String(revision), offset: String(cursor),
      }));
      setMore({ ...result, items: [...(more?.items ?? []), ...result.items] });
    } catch (cause) {
      if (cause instanceof VisitorError && [404,409].includes(cause.status)) reset();
      else setError(true);
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    const update = () => {
      restored.current = "";
      setFragment(location.hash);
    };
    addEventListener("hashchange", update);
    return () => removeEventListener("hashchange", update);
  }, []);

  const loadForAnchor = useEffectEvent(loadMore);
  useEffect(() => {
    if (photo || !firstPage || !fragment || restored.current === fragment) return;
    const photoAnchor = /^#photo-[\da-f-]{36}$/i.test(fragment);
    const chapterIndex = /^#publication-chapter-(\d+)$/.exec(fragment)?.[1];
    if (!photoAnchor && chapterIndex === undefined && fragment !== "#sequence") return;
    const chapter = chapterIndex === undefined ? undefined : chapters?.[Number(chapterIndex)];
    const chapterFirstPhoto = chapter?.itemIds[0];
    const chapterWaiting = chapterFirstPhoto && cursor != null && !error
      && !document.getElementById("photo-" + chapterFirstPhoto);
    const target = document.getElementById(fragment.slice(1));
    if (target && !chapterWaiting) {
      const frame = requestAnimationFrame(() => {
        restored.current = fragment;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: photoAnchor ? "nearest" : "start" });
      });
      return () => cancelAnimationFrame(frame);
    }
    if ((photoAnchor || chapterWaiting) && cursor != null && !pending && !error) void loadForAnchor();
  }, [photo, firstPage, more, cursor, pending, error, fragment, chapters]);

  if (current.error || first.error || detail.error) return <Empty retry={reset} />;
  if (!current.value) return <Loading />;
  const {page, cover} = current.value;
  const label = current.value.name || current.value.slug;
  if (photo) {
    if (!detail.value) return <Loading />;
    return <Suspense fallback={<Loading />}>
      <PhotoDetail key={detail.value.id} site={site} gallery={gallery} label={label} photo={detail.value} />
    </Suspense>;
  }
  const items = [...(firstPage?.items ?? []), ...(more?.items ?? [])];
  if (current.value.publicationTheme && page) return <>
    <ThemedPublication key={current.value.versionId} theme={current.value.publicationTheme} value={current.value}
      site={site} gallery={gallery} items={items} />
    {error && <p role="alert">无法加载更多照片。</p>}
    {cursor != null && <button className="load-more" disabled={pending} onClick={() => void loadMore()}>
      {pending ? "正在加载…" : "更多作品"}
    </button>}
  </>;
  return <>
    <div className={page && cover ? "collection-lead" : undefined}>
      {current.value.creativeVersion===1 && <a className="text-link"
        href={`/api/v1/visitor/sites/${site}/galleries/${gallery}/creative/${current.value.revision}/index.html`}>浏览完整网站 →</a>}
    <section className="intro gallery-intro">
      <a className="text-link" href={siteUrl(site)}>← 专题</a>
      <h1>{label}</h1>
      {current.value.description && <p>{current.value.description}</p>}
    </section>
    {page && cover && <PublicationCover key={cover.src.url} cover={cover}
      focus={items.find(i => i.id === page.coverPhotoId)?.focus ?? 50} />}
    </div>
    {page && firstPage && items.length > 0 && <nav className="series-index" aria-label="作品目录"><a href="#sequence">浏览作品 ↓</a></nav>}
    {!page && <div className="layout-choice" aria-label="照片布局">
      <button aria-pressed={layout === "masonry"} onClick={() => switchLayout("masonry")}>瀑布流</button>
      <button aria-pressed={layout === "grid"} onClick={() => switchLayout("grid")}>网格</button>
    </div>}
    {!firstPage ? <Loading /> : items.length
      ? page ? <PublishedTiles page={page} site={site} gallery={gallery} photos={items} />
      : <PhotoTiles site={site} gallery={gallery} photos={items} layout={layout} />
      : <p className="notice">此专题暂时没有可以浏览的照片。</p>}
    {error && <p role="alert">无法加载更多照片。</p>}
    {cursor != null && <button className="load-more" disabled={pending} onClick={() => void loadMore()}>
      {pending ? "正在加载…" : "更多作品"}
    </button>}
  </>;
}

function SignIn() {
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    const fields = new FormData(event.currentTarget);
    try {
      await read("/session", { method: "POST", data: Object.fromEntries(fields) });
      location.replace(returnUrl(new URLSearchParams(location.search).get("return")));
    } catch (cause) {
      setError(cause instanceof VisitorError && cause.status === 429
        ? cause.message : "无法登录，请检查账号和密码。");
      setSubmitting(false);
    }
  }
  return <section className="signin">
    <h1>登录</h1>
    <p>使用摄影师提供的账号查看好友作品。</p>
    <form onSubmit={event => void submit(event)}>
      <label>账号<input name="login" autoComplete="username" required maxLength={120} /></label>
      <label>密码<input name="password" type="password" autoComplete="current-password" required maxLength={256} /></label>
      <button type="submit" disabled={submitting}>{submitting ? "正在登录…" : "登录"}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  </section>;
}

function App() {
  const [viewEpoch, setViewEpoch] = useState(0);
  const [siteRetry, setSiteRetry] = useState(0);
  const account = useData<{ login: string }>("/session", viewEpoch);
  const siteView = useData<SiteView>("site" in route ? "/sites/" + route.site : undefined, viewEpoch + siteRetry);
  const theme = resolveTheme(siteView.value?.theme);
  useEffect(() => {
    document.documentElement.dataset.palette = theme.palette;
    document.documentElement.dataset.spacing = theme.spacing;
    document.documentElement.dataset.theme = theme.name;
  }, [theme.palette,theme.spacing,theme.name]);
  useEffect(() => {
    const revalidate = (event: PageTransitionEvent) => {
      if (event.persisted) setViewEpoch(value => value + 1);
    };
    let hidden = false;
    const visibility = () => {
      if (document.hidden) hidden = true;
      else if (hidden && account.value) setViewEpoch(value => value + 1);
    };
    addEventListener("pageshow", revalidate);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      removeEventListener("pageshow", revalidate);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [account.value]);
  return <>
    <a className="skip" href="#gallery-main">跳到作品</a>
    <Header site={"site" in route ? route.site : undefined} account={account.value?.login} />
    <main id="gallery-main" key={viewEpoch}>
      {siteView.value?.modules.some(module => module.href.startsWith("/gallery/")) &&
        <nav aria-label="站点系列">{siteView.value.modules.filter(module => module.href.startsWith("/gallery/"))
          .map(module => <a key={module.kind} href={module.href}>{module.title}</a>)}</nav>}
      {route.view === "home" ? <SiteIndex />
        : route.view === "site" ? <SitePage site={route.site} data={siteView} reloadSite={() => setSiteRetry(value => value + 1)} />
        : route.view === "gallery" ? <GalleryPage site={route.site} gallery={route.gallery} photo={route.photo} fallbackLayout={theme.layout} />
        : route.view === "sign-in" ? <SignIn />
        : <Empty />}
    </main>
    {(route.view === "gallery" || route.view === "site") && <footer className="collection-footer">
      <a href={siteUrl(route.site)}>{siteView.value?.name || "摄影作品"}　/　全部专题</a>
      <button onClick={() => window.scrollTo(0,0)}>返回顶部　↑</button>
    </footer>}
  </>;
}

createRoot(document.getElementById("root")!).render(<App />);
