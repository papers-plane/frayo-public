export type Rendition = { url: string; width: number; height: number };
export type Photo = {
  focus?: number;
  wide?: boolean;
  id: string;
  caption: string;
  tags: string[];
  renditions: { display: Rendition; thumbnail?: Rendition; full?: Rendition };
};
export type Gallery = {
  versionId?: string;
  cover?: { src: Rendition; alt: string } | null;
  page?: {
    templateId: "Grid" | "Masonry" | "Editorial" | "Justified" | "Story";
    columns: number;
    gap: number;
    coverPhotoId: string;
  };
  id: string;
  name: string;
  slug: string;
  description: string;
  audience: "public" | "friends";
  revision: number;
  firstPage?: Page;
};
export type Page = { items: Photo[]; revision: number; next: number | null };

export type Capture = {
  camera?: string;
  lens?: string;
  focalLengthMm?: number;
  aperture?: number;
  shutterSeconds?: string;
  iso?: number;
  captureDate?: string;
};
export type PhotoView = Photo & {
  previous: string | null;
  next: string | null;
  capture?: Capture | null;
};
