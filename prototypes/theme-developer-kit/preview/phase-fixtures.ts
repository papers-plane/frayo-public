import modern from "../imports/meridian.modern-portfolio@1.0.0.json";
import editorial from "../imports/meridian.editorial-magazine@1.0.0.json";
import studio from "../imports/meridian.photography-studio@1.0.0.json";
import darkroom from "../imports/meridian.darkroom@1.0.0.json";
import { type Gallery } from "../sdk/index.ts";
import { publicationV4, themeV2 } from "../sdk/phase01.ts";

const sources = [modern, editorial, studio, darkroom];
const compositions = [
  ["split", "panorama", "balanced", "compact"], ["poster", "split", "compact", "compact"],
  ["panorama", "poster", "compact", "balanced"], ["poster", "panorama", "compact", "immersive"],
] as const;
export const phaseThemes = sources.map((base, index) => {
  const [desktop, mobile, large, small] = compositions[index];
  return themeV2({ apiMajor: 2, base, hero: {
    desktop: { composition: desktop, screen: large }, mobile: { composition: mobile, screen: small },
  } });
});

export function phasePublication(source: Gallery, allowed: ReadonlySet<string>) {
  const versionId = "phase-01-fixture";
  const { title, description, coverId: coverPhotoId } = source;
  const body = source.photos.filter(photo => photo.id !== coverPhotoId);
  const snapshot = { versionId, page: { title, description, coverPhotoId, ...source.display, rendererVersion: 1 as const },
    firstPage: { next: null, items: source.photos.map(({ url, width, height, ...photo }) => ({
      ...photo, renditions: { display: { url, width, height } },
    })) } };
  const layouts = ["Editorial", "Grid", "Story"];
  return publicationV4(snapshot, allowed, source.chapters.length ? { versionId, chapters: source.chapters.map((chapter, i) => ({
    ...chapter, layout: layouts[i], coverId: body[chapter.start - 1].id,
  })) } : undefined);
}
