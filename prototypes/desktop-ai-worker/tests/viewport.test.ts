import test from "node:test";
import assert from "node:assert/strict";
import { gridWindow } from "../ui/studio/grid.ts";
import { ThumbnailCache } from "../ui/studio/cache.ts";

test("virtual rows cover every index and keep one scroll extent at different widths", () => {
  for (const width of [350, 864, 1280, 1680]) {
    const count = 5000;
    const seen = new Set<number>();
    let extent = 0;
    for (let top = 0; ; top += 600) {
      const { start, end, style } = gridWindow(count, 218, width, 760, top);
      const columns = Math.floor((width - 28) / 230);
      assert.equal(start % columns, 0);
      assert.ok(end - start < 100);
      const rows = Math.ceil((end - start) / columns);
      const height = style.paddingTop + style.paddingBottom + rows * (style.gridAutoRows + 12) - 12;
      if (!extent) extent = height;
      assert.ok(Math.abs(height - extent) < 0.01);
      for (let i = start; i < end; i++) seen.add(i);
      if (top >= extent) break;
    }
    assert.equal(seen.size, count);
    assert.equal(gridWindow(3, 218, width, 760, extent).start, 0);
  }
});

test("thumbnail LRU evicts by bytes and count and refuses oversized entries", () => {
  const cache = new ThumbnailCache(2, 5);
  const blob = new Blob(["ab"]);
  cache.put("a", blob);
  cache.put("b", blob);
  assert.equal(cache.get("a"), blob);
  cache.put("c", new Blob(["c"]));
  assert.equal(cache.get("b"), undefined);
  cache.put("c", new Blob(["1234"]));
  assert.equal(cache.get("a"), undefined);
  cache.put("d", new Blob(["123456"]));
  assert.equal(cache.get("d"), undefined);
  assert.equal(cache.get("c")?.size, 4);
});
