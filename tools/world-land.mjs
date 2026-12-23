/** Node.js 24. Input from https://naturalearth.s3.amazonaws.com/110m_physical/ne_110m_land.zip
 * Extract ne_110m_land.shp from version 4.1.0. Coordinates are equirectangular.
 * Usage: node tools/world-land.mjs ne_110m_land.shp > regenerated.svg (Node stdout, raw UTF-8).
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const bytes = readFileSync(process.argv[2]);
if (createHash('sha256').update(bytes).digest('hex') !== '8689e6932b8e370e2ca4587cf3ba21e460b1235db37b6ed3c172c35b4a6088de') throw Error('Expected Natural Earth land 110m v4.1.0');
// Normalize to six decimal degrees, then round exact half-centidegrees to even.
function fixed(n) {
  const low = Math.floor(n * 100);
  if (low % 2 === 0 && n === (low + 0.5) / 100 && Number.isInteger(n * 8)) return (low / 100).toFixed(2);
  return n.toFixed(2);
}
const paths = [];
for (let offset = 100; offset < bytes.length;) {
  const shape = offset + 8;
  if (bytes.readInt32LE(shape) !== 5) throw Error('Expected polygon');
  const parts = bytes.readInt32LE(shape + 36);
  const count = bytes.readInt32LE(shape + 40);
  const start = shape + 44;
  const points = start + 4 * parts;
  for (let i = 0; i < parts; ++i) {
    const first = bytes.readInt32LE(start + i * 4);
    const end = i + 1 === parts ? count : bytes.readInt32LE(start + (i + 1) * 4);
    const pairs = [];
    for (let j = first; j < end; ++j) {
      const x = bytes.readDoubleLE(points + 16 * j);
      const y = bytes.readDoubleLE(points + 16 * j + 8);
      pairs.push(fixed(180 + Number(x.toFixed(6))) + ',' + fixed(90 - Number(y.toFixed(6))));
    }
    paths.push('M' + pairs.join(' ') + 'Z');
  }
  offset = shape + 2 * bytes.readInt32BE(offset + 4);
}
process.stdout.write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 180"><path fill="#466357" fill-rule="evenodd" d="' + paths.join('') + '"/></svg>');

