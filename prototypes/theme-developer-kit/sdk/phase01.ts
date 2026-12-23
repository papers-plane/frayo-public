import { gallery, layouts, manifest, sections, type Gallery, type Layout, type ThemeManifest } from "./index.ts";

const compositions = ["split", "panorama", "poster"] as const;
const screens = ["compact", "balanced", "immersive"] as const;
type Hero = Readonly<{ composition: (typeof compositions)[number]; screen: (typeof screens)[number] }>;
export type ThemeV2 = Readonly<{ apiMajor: 2; base: ThemeManifest; hero: Readonly<{ desktop: Hero; mobile: Hero }> }>;
export type ChapterLayout = Readonly<{ layout?: Layout; coverId?: string }>;
type Dict = Record<string, unknown>;

function fields(value: unknown, required: readonly string[], optional: readonly string[] = []): Dict {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype ||
      required.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !required.includes(key) && !optional.includes(key)))
    throw Error("Unexpected or missing fields");
  return value as Dict;
}

function member<const T extends readonly string[]>(value: unknown, options: T): T[number] {
  if (typeof value !== "string" || !options.includes(value)) throw Error("Invalid option");
  return value;
}

function hero(value: unknown): Hero {
  const data = fields(value, ["composition", "screen"]);
  return Object.freeze({ composition: member(data.composition, compositions), screen: member(data.screen, screens) });
}

/** The v2 configuration wraps an unchanged v1 definition and uses host-rendered enums. */
export function themeV2(input: unknown): ThemeV2 {
  const value = fields(input, ["apiMajor", "base", "hero"]);
  if (value.apiMajor !== 2) throw Error("Unsupported API major");
  const base = manifest(value.base);
  const sizes = fields(value.hero, ["desktop"], ["mobile"]);
  const desktop = hero(sizes.desktop);
  const mobile = Object.hasOwn(sizes, "mobile") ? hero(sizes.mobile) : desktop;
  return Object.freeze({ apiMajor: 2, base, hero: Object.freeze({ desktop, mobile }) });
}

export function phaseSections(g: Gallery, t: ThemeManifest, overrides: readonly ChapterLayout[] = []) {
  const parts = sections(g, t);
  if (overrides.length && overrides.length !== g.chapters.length) throw Error("Chapter configuration count mismatch");
  return Object.freeze(parts.map((chapter, index) => {
    const data = fields(overrides[index] ?? {}, [], ["layout", "coverId"]);
    const layout = Object.hasOwn(data, "layout") ? member(data.layout, layouts) : chapter.layout;
    const cover = chapter.photos.find(photo => photo.id === data.coverId);
    if (Object.hasOwn(data, "coverId") && !cover) throw Error("Chapter cover must belong to its chapter");
    return Object.freeze({ ...chapter, layout, cover });
  }));
}

type VisitorSnapshot = {
  versionId: string;
  page: { title: string; description: string; coverPhotoId: string; templateId: Layout; columns: number; gap: number; rendererVersion: 1 };
  firstPage: { next: number | null; items: {
    id: string; caption: string; focus: number; wide: boolean;
    renditions: { display: { url: string; width: number; height: number } };
  }[] };
};

/** Project a fully collected v4 Visitor snapshot. A trusted host supplies authorized paths.
 * Sidecars are version-bound preview input, never stored into the snapshot by the SDK. */
export function publicationV4(snapshot: VisitorSnapshot, allowed: ReadonlySet<string>, sidecar?: unknown) {
  const version = snapshot.versionId;
  if (typeof version !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(version) ||
      snapshot.page.rendererVersion !== 1 || snapshot.firstPage.next !== null ||
      !Array.isArray(snapshot.firstPage.items) || snapshot.firstPage.items.length > 100)
    throw Error("A complete v4 Visitor snapshot is required");
  const page = snapshot.page;
  const photos = snapshot.firstPage.items.map((item, order) => ({
    id: item.id, order, caption: item.caption, url: item.renditions.display.url,
    width: item.renditions.display.width, height: item.renditions.display.height, focus: item.focus, wide: item.wide,
  }));
  const chapters: Dict[] = [];
  const configs: Dict[] = [];
  if (sidecar !== undefined) {
    const data = fields(sidecar, ["versionId", "chapters"]);
    if (data.versionId !== version || !Array.isArray(data.chapters) || data.chapters.length >= photos.length)
      throw Error("Chapter sidecar must target this version");
    for (const entry of data.chapters) {
      const { start, title, text, ...layout } = fields(entry, ["start", "title", "text"], ["layout", "coverId"]);
      chapters.push({ start, title, text });
      configs.push(layout);
    }
  }
  const result = gallery({ title: page.title, description: page.description, coverId: page.coverPhotoId, photos, chapters,
    display: { templateId: page.templateId, columns: page.columns, gap: page.gap } }, allowed, { visitorMedia: true });
  const overrides = configs.map((entry): ChapterLayout => {
    if (Object.hasOwn(entry, "coverId") && typeof entry.coverId !== "string") throw Error("Invalid chapter cover");
    return Object.freeze({
      ...(Object.hasOwn(entry, "layout") ? { layout: member(entry.layout, layouts) } : {}),
      ...(typeof entry.coverId === "string" ? { coverId: entry.coverId } : {}),
    });
  });
  // Validate membership before returning data, even when the caller has not selected a theme.
  const body = result.photos.filter(photo => photo.id !== result.coverId);
  for (const [i, override] of overrides.entries()) {
    if (override.coverId !== undefined && !body.slice(result.chapters[i].start - 1, (result.chapters[i + 1]?.start ?? body.length + 1) - 1)
      .some(photo => photo.id === override.coverId)) throw Error("Chapter cover must belong to its chapter");
  }
  return Object.freeze({ gallery: result, overrides: Object.freeze(overrides) });
}
