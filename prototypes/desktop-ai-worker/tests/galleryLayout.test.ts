import assert from "node:assert/strict";
import test from "node:test";
import { anchorTop, arrangePhotos, captureAnchor, gap, visibleTiles } from "../ui/galleryLayout.ts";

function photo(width: number, height: number, index: number) {
  return { rootId: 1, path: `${index}.jpg`, width, height, capturedAt: null, cameraModel: null };
}

test("masonry reserves the source aspect ratio across responsive widths", () => {
  const photos = [photo(1600, 900, 0), photo(600, 900, 1), photo(100, 100, 2), photo(6000, 450, 3)];
  for (const width of [340, 950]) {
    const layout = arrangePhotos(photos, width, "masonry");
    assert.equal(layout.columns.length, width === 340 ? 2 : 5);
    for (const tile of layout.tiles) {
      const item = photos[tile.index];
      assert.ok(Math.abs(tile.width / tile.height - item.width / item.height) < 0.0001);
      assert.ok(tile.x + tile.width <= width + 0.001);
    }
    for (const column of layout.columns) {
      column.slice(1).forEach((tile, index) => {
        const previous = column[index];
        assert.equal(tile.y, previous.y + previous.height + gap);
      });
    }
  }
});

test("grid tiles are square and layout changes keep the anchor photo in view", () => {
  const photos = Array.from({ length: 100 }, (_, index) => photo(100 * ((index % 4) + 1), 200, index));
  const masonry = arrangePhotos(photos, 940, "masonry");
  const grid = arrangePhotos(photos, 650, "grid");
  assert.ok(grid.tiles.every((tile) => tile.width === tile.height && tile.width === grid.tiles[0].width));
  const anchor = captureAnchor(masonry.columns, 700)!;
  const top = anchorTop(grid.tiles, anchor)!;
  const tile = grid.tiles[anchor.index];
  assert.ok(top < tile.y + tile.height && top + 400 > tile.y);
  const resized = arrangePhotos(photos, 310, "masonry");
  const resizedTop = anchorTop(resized.tiles, anchor)!;
  assert.ok(resizedTop < resized.tiles[anchor.index].y + resized.tiles[anchor.index].height);
});

test("virtual window matches geometry without mounting a full gallery", () => {
  const photos = Array.from({ length: 50_000 }, (_, index) => photo(300, 100 * ((index % 4) + 1), index));
  for (const mode of ["masonry", "grid"] as const) {
    const layout = arrangePhotos(photos, 950, mode);
    for (const top of [0, 12_000, layout.height - 700]) {
      const bottom = top + 700;
      const visible = visibleTiles(layout.columns, top, bottom);
      assert.ok(visible.length > 0 && visible.length < 150);
      assert.deepEqual(visible, layout.tiles.filter((tile) => tile.y < bottom && tile.y + tile.height > top));
    }
  }
});
