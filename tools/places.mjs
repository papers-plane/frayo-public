/** Node.js 24. Run from the directory containing the extracted Natural Earth 110m populated places 5.1.2 files. */
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";

function read(ext, sha) {
  const bytes = readFileSync("ne_110m_populated_places." + ext);
  if (createHash("sha256").update(bytes).digest("hex") !== sha) throw Error("Unexpected " + ext + " digest");
  return bytes;
}

const table = read("dbf", "b78126aa012e244fc293e7a86297af872c8630917c72721d64ebd97e65c01b59");
const points = read("shp", "b9e20f6dd2896285370d049f3e09159b64317a4102fbbc2390171246e8b3a7d0");
const start = table.readUInt16LE(8);
const size = table.readUInt16LE(10);
const fields = [];
for (let p = 32; p < start - 1; p += 32) {
  fields.push([table.toString("utf8", p, p+11).split("\0")[0], table[p+16]]);
}
const cities = [];
for (let i = 0; i < table.readUInt32LE(4); i++) {
  const row = {};
  let offset = start + i * size + 1;
  for (const [key, width] of fields) {
    row[key] = table.toString("utf8", offset, offset + width).trim();
    offset += width;
  }
  // Shapefile point records occupy 28 bytes including their record header.
  cities.push({
    label: row.NAME_ZH + " / " + row.NAME + " (" + row.ADM0NAME + ")",
    x: Number(points.readDoubleLE(112 + i*28).toFixed(3)),
    y: Number(points.readDoubleLE(120 + i*28).toFixed(3)),
  });
}
cities.sort((a,b) => a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
// Preserve the legacy numeric representation, including integral coordinates.
const coord = n => Number.isInteger(n) ? n.toFixed(1) : String(n);
const records = cities.map(({label,x,y}) =>
  '{"label":' + JSON.stringify(label) + ',"x":' + coord(x) + ',"y":' + coord(y) + '}');
process.stdout.write('[' + records.join(',') + ']\n');

