import type { MemoryModule, Theme } from "./theme";
import type { PublicationLayout, PublicationTheme } from "./publicationTheme";

export type Site = { id: string; name: string; description: string };
export type Rendition = { url: string; width: number; height: number };
export type Photo = {
  focus?: number; wide?: boolean;
  thumbHash?: string;
  id: string;
  caption: string;
  tags: string[];
  renditions: { display: Rendition; thumbnail?: Rendition; full?: Rendition };
};
type Cover = { src: Rendition; thumbnail?: Rendition; alt: string; thumbHash?: string };
export type Gallery = {
    creativeVersion?: number;
  versionId?: string;
  publicationTheme?: PublicationTheme;
  cover?: Cover | null;
  page?: {
    templateId: PublicationLayout;
    columns: number; gap: number; coverPhotoId: string;
  };
  id: string;
  name: string;
  slug: string;
  description: string;
  audience: "public" | "friends";
  revision: number;
  firstPage?: Page;
};
export type Card = Gallery & { cover: Cover | null };
export type SiteView = Site & {
  theme: Theme;
  modules: MemoryModule[];
};
export type Page = { items: Photo[]; revision: number; next: number | null };
export type Cards = { items: Card[]; next: { position: number; id: string } | null };
export type Capture = {
  camera?: string;
  lens?: string;
  focalLengthMm?: number;
  aperture?: number;
  shutterSeconds?: string;
  iso?: number;
  captureDate?: string;
};
export type PhotoView = Photo & { previous: string | null; next: string | null; capture?: Capture | null };

export class VisitorError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function read<T>(
  path: string,
  options: { signal?: AbortSignal; method?: "GET" | "POST" | "DELETE"; data?: object } = {},
): Promise<T> {
  const response = await fetch("/api/v1/visitor" + path, {
    credentials: "same-origin",
    cache: "no-store",
    method: options.method,
    signal: options.signal,
    headers: {
      "X-Frayo-Visitor": "1",
      ...(options.data ? { "Content-Type": "application/json" } : {}),
    },
    body: options.data ? JSON.stringify(options.data) : undefined,
  });
  if (!response.ok) {
    throw new VisitorError(response.status, response.status === 429 ? "请求较多，请稍后重试。" : "暂时无法访问。");
  }
  return response.status === 204 ? undefined as T : await response.json() as T;
}
