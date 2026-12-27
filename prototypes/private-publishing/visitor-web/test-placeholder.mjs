import assert from 'node:assert/strict';
import { thumbHashToRGBA } from 'thumbhash';
for (const fixture of ['1fsDBYCHh4iId4dwd3h4h4eHcHgI', '1fsDBYCHh4iIh3dweHh4h4d3cHgH']) {
  const { w, h, rgba } = thumbHashToRGBA(Buffer.from(fixture, 'base64'));
  assert.deepEqual([w, h], [32, 23]);
  assert.deepEqual(Buffer.from(rgba), Buffer.alloc(w * h * 4, Buffer.from([254, 0, 1, 255])));
}
