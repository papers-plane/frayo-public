export type Route =
  | { view: "home" }
  | { view: "sign-in" }
  | { view: "site"; site: string }
  | { view: "gallery"; site: string; gallery: string; photo?: string }
  | { view: "missing" };

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const base = "/gallery";

export function parseRoute(path: string): Route {
  const pieces = path.replace(/\/$/, "").split("/").slice(1);
  if (pieces[0] !== "gallery") return { view: "missing" };
  if (pieces.length === 1) return { view: "home" };
  if (pieces.length === 2 && pieces[1] === "sign-in") return { view: "sign-in" };
  const [, sites, site, galleries, gallery, photos, photo] = pieces;
  if (sites !== "sites" || !uuid.test(site ?? "")) return { view: "missing" };
  if (pieces.length === 3) return { view: "site", site };
  if (galleries !== "galleries" || !uuid.test(gallery ?? "")) return { view: "missing" };
  if (pieces.length === 5) return { view: "gallery", site, gallery };
  if (pieces.length === 7 && photos === "photos" && uuid.test(photo ?? "")) return { view: "gallery", site, gallery, photo };
  return { view: "missing" };
}

export const home = base + "/";
export const siteUrl = (site: string) => base + "/sites/" + site;
export const galleryUrl = (site: string, gallery: string) => siteUrl(site) + "/galleries/" + gallery;
export const photoUrl = (site: string, gallery: string, photo: string) => galleryUrl(site, gallery) + "/photos/" + photo;

export function returnUrl(value: string | null): string {
  if (!value || !value.startsWith("/gallery/")) return home;
  const route = parseRoute(value);
  return route.view === "missing" || route.view === "sign-in" ? home : value;
}
