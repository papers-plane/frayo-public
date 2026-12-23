/** FRAYO Theme SDK v1. Data-only, shared by Node and the trusted preview. */
export const layouts = [
  "Masonry",
  "Grid",
  "Justified",
  "Editorial",
  "Story",
] as const;
export type Layout = (typeof layouts)[number];
export type ThemeConfig = Readonly<{
  paper: string;
  ink: string;
  accent: string;
  font: "serif" | "sans";
  hero: "split" | "panorama" | "poster";
  align: "left" | "center";
  nav: "chapters" | "minimal";
  layouts: readonly Layout[];
  columns: number;
  mobileColumns: number;
  gap: number;
  maxWidth: number;
  titleScale: number;
  chapterSpace: number;
  showNumbers: boolean;
}>;
export type ThemeMetadata = Readonly<{
  id: string;
  version: string;
  name: string;
  author: string;
  description: string;
}>;
export type ThemeManifest = ThemeMetadata &
  Readonly<{ apiMajor: 1; config: ThemeConfig }>;
export type Photo = Readonly<{
  id: string;
  order: number;
  caption: string;
  url: string;
  width: number;
  height: number;
  focus: number;
  wide: boolean;
}>;
export type Chapter = Readonly<{ start: number; title: string; text: string }>;
export type Gallery = Readonly<{
  title: string;
  description: string;
  coverId: string;
  photos: readonly Photo[];
  chapters: readonly Chapter[];
  display: Readonly<{ templateId: Layout; gap: number; columns: number }>;
}>;
export type View = Readonly<{ width: number; mode: "mobile" | "desktop" }>;
export const viewport = (width: number): View =>
  Object.freeze({ width, mode: width <= 760 ? "mobile" : "desktop" });
export type Phase = "mount" | "ready" | "resize" | "dispose" | "error";
export const maxBytes = 16384;
type Dict = Record<string, unknown>;
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
function fields(value: unknown, names: string): asserts value is Dict {
  check(
    value &&
      typeof value === "object" &&
      Object.getPrototypeOf(value) === Object.prototype,
    "Expected plain object",
  );
  const keys = names.split(" ");
  check(
    Object.keys(value).length === keys.length &&
      keys.every((k) => Object.hasOwn(value, k)),
    "Required fields only: " + names,
  );
}
function str(v: unknown, n: number, empty = false): asserts v is string {
  check(
    typeof v === "string" &&
      v.length <= n &&
      (empty || v.trim()) &&
      !/[<>\u0000-\u001f]/u.test(v),
    "Invalid text (limit " + n + ")",
  );
}
function num(v: unknown, min: number, max: number): asserts v is number {
  check(
    typeof v === "number" && Number.isInteger(v) && v >= min && v <= max,
    "Integer outside " + min + ".." + max,
  );
}
function one(v: unknown, options: readonly string[]) {
  check(
    typeof v === "string" && options.includes(v),
    "Expected " + options.join(" / "),
  );
}
function freeze<T>(v: T): T {
  if (v && typeof v === "object") {
    for (const child of Object.values(v)) freeze(child);
    Object.freeze(v);
  }
  return v;
}
/** Strict, recursive validation. Freezes the supplied plain JSON object. */
export function manifest(v: unknown): ThemeManifest {
  fields(v, "apiMajor id version name author description config");
  check(v.apiMajor === 1, "Unsupported API major");
  str(v.id, 64);
  str(v.version, 32);
  str(v.name, 64);
  str(v.author, 80);
  str(v.description, 240);
  check(
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(v.id),
    "Reserved device name",
  );
  check(
    /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(v.id),
    "Expected dotted id",
  );
  check(
    /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(v.version),
    "Expected x.y.z",
  );
  const c = v.config;
  fields(
    c,
    "paper ink accent font hero align nav layouts columns mobileColumns gap maxWidth titleScale chapterSpace showNumbers",
  );
  for (const color of [c.paper, c.ink, c.accent]) {
    check(
      typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color),
      "Expected #RRGGBB",
    );
  }
  one(c.font, ["serif", "sans"]);
  one(c.hero, ["split", "panorama", "poster"]);
  one(c.align, ["left", "center"]);
  one(c.nav, ["chapters", "minimal"]);
  check(Array.isArray(c.layouts), "layouts must be an array");
  num(c.layouts.length, 1, 8);
  for (const l of c.layouts) one(l, layouts);
  num(c.columns, 2, 5);
  num(c.mobileColumns, 1, 2);
  num(c.gap, 2, 36);
  num(c.maxWidth, 880, 1600);
  num(c.titleScale, 4, 10);
  num(c.chapterSpace, 24, 144);
  check(typeof c.showNumbers === "boolean", "showNumbers must be boolean");
  return freeze(v as ThemeManifest);
}
/** Validate public DTOs only. The host supplies allowed asset paths. */
export function gallery(value: unknown, allowed: ReadonlySet<string>, { visitorMedia = false } = {}): Gallery {
  fields(value, "title description coverId photos chapters display");
  str(value.title, 120);
  str(value.description, 2000, true);
  str(value.coverId, 64);
  const { photos, display, chapters } = value;
  fields(display, "templateId columns gap");
  one(display.templateId, layouts);
  num(display.columns, 2, 5);
  num(display.gap, 2, 36);
  check(
    Array.isArray(photos) && photos.length > 0 && photos.length <= 10000,
    "Invalid photo count",
  );
  const ids = new Set<string>();
  photos.forEach((p: unknown, i: number) => {
    fields(p, "id order caption url width height focus wide");
    str(p.id, 64);
    str(p.caption, 1000, true);
    str(p.url, visitorMedia ? 200 : 120);
    check(
      /^[a-zA-Z0-9_-]+$/.test(p.id) && !ids.has(p.id) && p.order === i,
      "Invalid identity or order",
    );
    ids.add(p.id);
    check(
      allowed.has(p.url) && (/^\/plates\/[A-Za-z0-9_-]+\.webp$/.test(p.url) || (visitorMedia &&
        /^\/api\/v1\/visitor\/sites\/[a-f0-9-]{36}\/galleries\/[a-f0-9-]{36}\/media\/\d+\/[a-f0-9-]{36}\/(?:thumbnail|display|full)$/i.test(p.url))),
      "Unknown asset",
    );
    num(p.width, 1, 20000);
    num(p.height, 1, 20000);
    num(p.focus, 0, 100);
    check(typeof p.wide === "boolean", "Invalid wide");
  });
  check(ids.has(value.coverId), "Unknown cover");
  check(Array.isArray(chapters), "Invalid chapters");
  let last = 0;
  chapters.forEach((chapter: unknown, i: number) => {
    fields(chapter, "start title text");
    str(chapter.title, 120);
    str(chapter.text, 2000, true);
    num(chapter.start, i ? last + 1 : 1, i ? photos.length - 1 : 1);
    last = chapter.start;
    check(last < photos.length, "Empty chapter");
  });
  return freeze(value as Gallery);
}
/** One-based starts refer to the sequence after removing the cover. */
export function sections(g: Gallery, t: ThemeManifest) {
  const body = g.photos.filter((p) => p.id !== g.coverId);
  const parts = g.chapters.length
    ? g.chapters
    : [{ start: 1, title: "", text: "" }];
  return freeze(
    parts.map((ch, i) => ({
      ...ch,
      layout: t.config.layouts[i % t.config.layouts.length],
      photos: body.slice(
        ch.start - 1,
        parts[i + 1] ? parts[i + 1].start - 1 : body.length,
      ),
    })),
  );
}
async function sha256(s: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(s),
  );
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export function parse(text: string): unknown {
  check(new TextEncoder().encode(text).length <= maxBytes, "Over 16 KiB");
  return JSON.parse(text);
}
/** Digest protects integrity only. It is not a publisher signature. */
export async function pack(input: unknown) {
  const theme = manifest(input);
  const result = JSON.stringify({
    format: "frayo-theme/1",
    theme,
    sha256: await sha256(JSON.stringify(theme)),
  });
  parse(result);
  return result;
}
/** Returns a validated frozen manifest. Never evaluates bundled code. */
export async function unpack(text: string) {
  const data = parse(text);
  fields(data, "format theme sha256");
  check(data.format === "frayo-theme/1", "Unsupported format");
  const theme = manifest(data.theme);
  check(
    data.sha256 === (await sha256(JSON.stringify(theme))),
    "Checksum mismatch",
  );
  return theme;
}
