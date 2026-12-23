import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { phaseSections, publicationV4, themeV2 } from "../sdk/phase01.ts";
import { manifest } from "../sdk/index.ts";

const base = () => JSON.parse(readFileSync("imports/meridian.darkroom@1.0.0.json", "utf8"));
const id = "054859e5-ef61-4582-ac96-a2ec05102aff";
const assets = new Set(Array.from({ length: 4 }, (_, i) => `/plates/test${i}.webp`));
const snapshot = () => ({ versionId: id, page: {
  title: "Fixture", description: "Synthetic controlled fixture", coverPhotoId: "v0", templateId: "Grid" as const,
  columns: 3, gap: 8, rendererVersion: 1 as const,
}, firstPage: { next: null as number | null, items: [...assets].map((url, i) => ({
  id: "v" + i, caption: "", focus: 50, wide: false, renditions: { display: { url, width: 800, height: 600 } },
})) } });

test("v2 hero resolves independent composition and bounded size, inherits omitted mobile", () => {
  const desktop = { composition: "split", screen: "compact" };
  const mobile = { composition: "poster", screen: "immersive" };
  const frame = { apiMajor: 2, base: base(), hero: { desktop, mobile } };
  assert.deepEqual(themeV2(frame).hero, { desktop, mobile });
  assert.deepEqual(themeV2({ ...frame, hero: { desktop } }).hero.mobile, desktop);
  assert.throws(() => themeV2({ ...frame, hero: { desktop: { ...desktop, screen: "100vh" } } }));
  assert.throws(() => themeV2({ ...frame, script: "document.cookie" }));
  assert.equal(manifest(base()).version, "1.0.0");
});

test("v4 snapshots stay unchanged and sidecars bind covers and layout to this version and chapter", () => {
  const prior = snapshot();
  const before = structuredClone(prior);
  const chapters = [{ start: 1, title: "One", text: "", layout: "Grid", coverId: "v1" },
                    { start: 2, title: "Two", text: "", layout: "Editorial", coverId: "v3" }];
  const result = publicationV4(prior, assets, { versionId: id, chapters });
  const sections = phaseSections(result.gallery, manifest(base()), result.overrides);
  assert.deepEqual(sections.map(part => [part.layout, part.cover?.id]), [["Grid", "v1"], ["Editorial", "v3"]]);
  assert.deepEqual(prior, before);
  assert.equal(publicationV4(prior, assets).gallery.display.templateId, "Grid");
  assert.equal(publicationV4(prior, assets).gallery.chapters.length, 0);
  assert.throws(() => publicationV4(prior, assets, { versionId: "old-id", chapters }));
  assert.throws(() => publicationV4(prior, assets, { versionId: id,
    chapters: [chapters[0], { ...chapters[1], coverId: "v1" }] }));
  assert.throws(() => publicationV4({ ...prior, firstPage: { ...prior.firstPage, next: 24 } }, assets));
});

test("v4 projection uses identical host-authorized resource paths and rejects external URLs", () => {
  const source = snapshot();
  const path = `/api/v1/visitor/sites/${id}/galleries/${id}/media/4/${id}/display`;
  source.firstPage.items[0].renditions.display.url = path;
  assert.throws(() => publicationV4(source, assets));
  assert.equal(publicationV4(source, new Set([...assets, path])).gallery.photos[0].url, path);
  source.firstPage.items[0].renditions.display.url = "https://example.com/asset.webp";
  assert.throws(() => publicationV4(source, new Set([...assets, "https://example.com/asset.webp"])));
});
