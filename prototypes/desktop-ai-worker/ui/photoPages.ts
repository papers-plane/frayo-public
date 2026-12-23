import { invoke } from "@tauri-apps/api/core";

export interface PhotoKey {
  rootId: number;
  path: string;
}

export interface LibraryPhoto extends PhotoKey {
  width: number | null;
  height: number | null;
  capturedAt: string | null;
  cameraModel: string | null;
}

export interface PhotoCursor extends PhotoKey {
  revision: string;
}

export interface PhotoPage {
  revision: string;
  reset: boolean;
  photos: LibraryPhoto[];
  nextCursor: PhotoCursor | null;
  queryMs: number;
}

export function loadPhotoPage(library: string, cursor: PhotoCursor | null) {
  return invoke<PhotoPage>("library_photo_page", { library, cursor });
}
