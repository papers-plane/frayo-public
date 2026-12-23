import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  manifest,
  parse,
  pack,
  unpack,
  gallery,
  viewport,
  sections,
  layouts,
} from "../sdk/index.ts";
const read = (p: string) => readFileSync(p, "utf8");
const starter = () => JSON.parse(read("starter-template/theme.json"));
const data = (name = "Editorial") =>
  JSON.parse(read("demo-data/" + name + ".json"));
const allowed = new Set(
  readdirSync("public/plates").map((file) => "/plates/" + file),
);
test("starter and alternate validate; breakpoint uses document width", () => {
  for (const f of [starter(), JSON.parse(read("examples/night.json"))])
    assert.equal(manifest(f).apiMajor, 1);
  assert.equal(viewport(760).mode, "mobile");
  assert.equal(viewport(761).mode, "desktop");
});
test("all renderer ids allowed and values frozen", () => {
  const v = starter();
  v.config.layouts = [...layouts];
  const t = manifest(v);
  assert.ok(Object.isFrozen(t.config.layouts));
  assert.throws(() => {
    v.config.columns = 2;
  });
});
test("reject executable extensions, unsupported versions, paths, unknown keys", () => {
  for (const bad of [
    { apiMajor: 2 },
    { id: "../demo" },
    { id: "con.demo" },
    { id: "foo/bar" },
    { version: "1.0.0+../../" },
    { script: "x" },
    { name: "<img>" },
    { assets: [] },
    { token: "x" },
    { entry: "index.js" },
  ])
    assert.throws(() => manifest({ ...starter(), ...bad }));
  assert.throws(() =>
    manifest(
      JSON.parse('{"__proto__":{},' + JSON.stringify(starter()).slice(1)),
    ),
  );
});
test("reject CSS injection, invalid bounds, unknown layout and config", () => {
  for (const bad of [
    { ink: "url(https://example.invalid)" },
    { columns: 6 },
    { gap: 0 },
    { mobileColumns: 3 },
    { titleScale: NaN },
    { layouts: [] },
    { layouts: ["RawHTML"] },
    { font: "url(x)" },
    { css: "*" },
    { showNumbers: 1 },
  ]) {
    const v = starter();
    Object.assign(v.config, bad);
    assert.throws(() => manifest(v));
  }
});
test("only exact public paths, no traversal, private paths, foreign origins or credentials", () => {
  for (const url of [
    "/plates/Unknown.webp",
    "/plates/../Grid00.webp",
    "/plates/Grid00.webp?token=x",
    "C:/folder/p.jpg",
    "//example.invalid/x",
    "blob:local",
    "data:image/jpeg,",
    "javascript:void(0)",
    "/plates/%2E%2E/file",
  ]) {
    const g = data();
    g.photos[0].url = url;
    assert.throws(() => gallery(g, allowed));
  }
});
test("closed gallery contract rejects private properties and invalid relations", () => {
  for (const extra of [
    "token",
    "password",
    "invite",
    "exif",
    "GPS",
    "database",
    "original",
    "privatePath",
    "approvedCapture",
  ]) {
    const g = data();
    g.photos[0][extra] = "forbidden";
    assert.throws(() => gallery(g, allowed));
    assert.throws(() => gallery({ ...data(), [extra]: true }, allowed));
  }
  for (const bad of [
    { order: 2 },
    { id: "p1" },
    { width: 0 },
    { focus: 101 },
    { wide: "yes" },
  ]) {
    const g = data();
    Object.assign(g.photos[0], bad);
    assert.throws(() => gallery(g, allowed));
  }
  const g = data();
  g.chapters[1].start = 1;
  assert.throws(() => gallery(g, allowed));
  assert.throws(() => gallery({ ...data(), coverId: "absent" }, allowed));
});
test("chapter and flat fixtures preserve order, exclude cover once, deep freeze", () => {
  for (const name of ["Editorial", "Grid"]) {
    const g = gallery(data(name), allowed);
    const parts = sections(g, manifest(starter()));
    assert.equal(parts.length, name === "Editorial" ? 3 : 1);
    assert.ok(Object.isFrozen(g.photos[0]) && Object.isFrozen(parts[0].photos));
    assert.deepEqual(
      parts.flatMap((p) => p.photos),
      g.photos.slice(1),
    );
  }
});
test("plate hashes match their fixture source, with no embedded EXIF, GPS or XMP", () => {
  const sources = read("demo-data/SOURCES.md");
  const generated = existsSync("demo-data/plate-build.json") ? JSON.parse(read("demo-data/plate-build.json")) : null;
  const hashes = new Set<string>();
  for (const p of [...data().photos, ...data("Grid").photos]) {
    const bytes = readFileSync("public" + p.url);
    assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
    for (const marker of ["EXIF", "XMP ", "GPSInfo"])
      assert.equal(bytes.includes(marker), false);
    const hash = createHash("sha256").update(bytes).digest("hex");
    assert.ok(!hashes.has(hash));
    hashes.add(hash);
    const row = sources
      .split("\n")
      .find((line) => line.startsWith("|" + p.url.slice(8, -5) + "|"));
    if (generated) {
      assert.equal(hash, generated[p.url.slice(8)]);
      const full = readFileSync("public/plates/full-" + p.url.slice(8));
      assert.equal(full.toString("ascii", 8, 12), "WEBP");
      assert.equal(createHash("sha256").update(full).digest("hex"), generated["full-" + p.url.slice(8)]);
      for (const marker of ["EXIF", "XMP ", "GPSInfo"]) assert.equal(full.includes(marker), false);
    } else assert.ok(row?.includes(hash) && row.includes("publicdomain/zero/1.0"));
  }
  assert.equal(hashes.size * (generated ? 2 : 1), allowed.size);
});
test("versioned package roundtrip, deterministic output, tamper and size rejection", async () => {
  const encoded = await pack(starter());
  assert.deepEqual(await unpack(encoded), starter());
  assert.equal(await pack(await unpack(encoded)), encoded);
  const env = JSON.parse(encoded);
  env.theme.config.gap++;
  await assert.rejects(unpack(JSON.stringify(env)), /Checksum/);
  await assert.rejects(unpack(encoded.replace("theme/1", "theme/2")));
  await assert.rejects(
    unpack(JSON.stringify({ ...JSON.parse(encoded), extra: true })),
  );
  assert.throws(() => parse(" ".repeat(16386)));
  await assert.rejects(unpack("PK"));
});
test("CLI checks both SDK and starter", () => {
  const result = spawnSync(process.execPath, ["sdk/cli.ts", "check"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
});

test("starter text and accent contrast with paper", () => {
  function luminance(color: string) {
    const [r, g, b] = color
      .slice(1)
      .match(/../g)!
      .map((hex) => {
        const v = parseInt(hex, 16) / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const { paper, ink, accent } = manifest(starter()).config;
  for (const color of [ink, accent]) {
    const a = luminance(paper),
      b = luminance(color);
    assert.ok(
      (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5,
      "Text contrast must reach 4.5:1",
    );
  }
});

test("import rejects a conflicting version and preserves the first file", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const cwd = mkdtempSync(join(tmpdir(), "frayo-import-"));
  try {
    const v = starter();
    const file = join(cwd, "trial.frayo-theme");
    const run = () =>
      spawnSync(process.execPath, [resolve("sdk/cli.ts"), "import", file], {
        cwd,
        encoding: "utf8",
      });
    writeFileSync(file, await pack(v));
    assert.equal(run().status, 0);
    const first = join(cwd, "imports", v.id + "@" + v.version + ".json");
    const old = read(first);
    writeFileSync(
      file,
      await pack({ ...v, name: "Other edition", author: "Other author" }),
    );
    assert.notEqual(run().status, 0);
    assert.equal(read(first), old);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
