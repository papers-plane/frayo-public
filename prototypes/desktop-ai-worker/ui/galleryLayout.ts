import type { LibraryPhoto } from "./photoPages.ts";

export const gap = 10;
export type GalleryMode = "masonry" | "grid";

export interface Tile {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScrollAnchor {
  index: number;
  offset: number;
}

export function arrangePhotos(photos: readonly LibraryPhoto[], width: number, mode: GalleryMode) {
  const count = Math.max(1, Math.floor((width + gap) / (155 + gap)));
  const columnWidth = (width - (count - 1) * gap) / count;
  const columns: Tile[][] = Array.from({ length: count }, () => []);
  const ends = columns.map(() => 0);
  const tiles = photos.map(({ width, height }, index) => {
    let column = 0;
    for (let candidate = 1; candidate < count; candidate++) {
      if (ends[candidate] < ends[column]) column = candidate;
    }
    const ratio = mode === "masonry" && width && height && width > 0 && height > 0 ? width / height : 1;
    const tile = {
      index, x: column * (columnWidth + gap), y: ends[column],
      width: columnWidth, height: columnWidth / ratio,
    };
    columns[column].push(tile);
    ends[column] += tile.height + gap;
    return tile;
  });
  return { tiles, columns, height: Math.max(0, ...ends) - (tiles.length ? gap : 0) };
}

function firstAfter(column: readonly Tile[], top: number) {
  let start = 0;
  let end = column.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    const tile = column[middle];
    if (tile.y + tile.height <= top) start = middle + 1;
    else end = middle;
  }
  return start;
}

export function visibleTiles(columns: readonly Tile[][], top: number, bottom: number) {
  const visible: Tile[] = [];
  for (const column of columns) {
    for (let index = firstAfter(column, top); index < column.length && column[index].y < bottom; index++) {
      visible.push(column[index]);
    }
  }
  return visible.sort((a, b) => a.index - b.index);
}

export function captureAnchor(columns: readonly Tile[][], scrollTop: number): ScrollAnchor | undefined {
  const [tile] = columns.map((column) => column[firstAfter(column, scrollTop)])
    .filter(Boolean).sort((a, b) => a.index - b.index);
  return tile && { index: tile.index, offset: scrollTop - tile.y };
}

export function anchorTop(tiles: readonly Tile[], anchor: ScrollAnchor) {
  const tile = tiles[anchor.index];
  return tile && Math.max(0, tile.y + Math.min(anchor.offset, tile.height - 1));
}
