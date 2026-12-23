import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { preview } from "vite";

const out = resolve(process.argv[2] ?? "screenshots");
await mkdir(out, { recursive: true });
const candidates = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean)
  .flatMap(root => ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"]
    .map(path => join(root, path)));
const browser = await chromium.launch({ executablePath: process.env.FRAYO_BROWSER ?? candidates.find(existsSync) });
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const names = ["Modern Portfolio", "Editorial Magazine", "Photography Studio", "Darkroom"];
const expected = [["split", "panorama"], ["poster", "split"], ["panorama", "poster"], ["poster", "panorama"]];
const result = [];
try {
  for (const [i, name] of names.entries()) {
    for (const [mode, width, height, mobile] of [["desktop", 1440, 900, false], ["mobile", 390, 844, true]]) {
      const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
      const url = `${origin}/?canvas&theme=phase-${i}&data=0`;
      assert.equal((await page.goto(url)).status(), 200);
      await page.locator('.book[data-api="2"]').waitFor();
      await page.evaluate(async () => {
        await document.fonts.ready;
        const images = [...document.images];
        images.forEach(image => { image.loading = "eager"; });
        await Promise.all(images.map(image => image.decode()));
      });
      const facts = await page.evaluate(() => {
        const header = document.querySelector(".book header");
        return { hero: header.className, size: header.dataset.screen,
          titleBottom: header.querySelector("h1").getBoundingClientRect().bottom,
          coverBottom: header.querySelector("img").getBoundingClientRect().bottom,
          indexBottom: document.querySelector(".book .index").getBoundingClientRect().bottom,
          coverCount: document.querySelectorAll(".chapter-cover").length,
          layouts: [...document.querySelectorAll("section[data-layout]")].map(section => section.dataset.layout),
          pageHeight: document.documentElement.scrollHeight, pageWidth: document.documentElement.scrollWidth };
      });
      assert.equal(facts.hero, expected[i][mobile ? 1 : 0]);
      assert.deepEqual(facts.layouts, ["Editorial", "Grid", "Story"]);
      assert.equal(facts.coverCount, 3);
      assert(facts.titleBottom <= height && facts.coverBottom <= height && facts.indexBottom <= height);
      assert(facts.pageWidth <= width);
      const filename = `${name.toLowerCase().replaceAll(" ", "-")}-${mode}.png`;
      await page.screenshot({ path: join(out, filename), fullPage: true, animations: "disabled" });
      result.push({ name, mode, width, height, filename, ...facts });
      if (!i && !mobile) {
        await page.locator(".book header button.cover").click();
        await page.getByRole("button", { name: "查看高清" }).click();
        await page.waitForFunction(() => document.querySelector(".view-image img")?.currentSrc.includes("/plates/full-"));
        await page.locator(".view-image img").evaluate(image => image.decode());
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.querySelector(".view-image img")?.currentSrc.includes("/plates/full-"));
        await page.keyboard.press("Escape");
        await page.locator(".book header button.cover").waitFor();
      }
      await page.close();
    }
  }
  const page = await browser.newPage();
  await page.goto(`${origin}/?canvas&theme=starter&data=0`);
  await page.locator('.book[data-api="1"]').waitFor();
  assert.equal(await page.locator(".chapter-cover").count(), 0);
  for (const [i, name] of names.entries()) {
    await page.goto(`${origin}/?canvas&theme=legacy-${i}&data=0`);
    await page.locator('.book[data-api="1"] nav').first().getByText(name, { exact: true }).waitFor();
    assert.equal(await page.locator(".chapter-cover").count(), 0);
  }
  await page.goto(`${origin}/?canvas&theme=phase-0&data=1`);
  await page.locator('section[data-layout="Grid"]').waitFor();
  assert.equal(await page.locator(".chapter-cover").count(), 0);
  const columns = mode => result.filter(item => item.mode === mode).map(({ name, filename }) =>
    `<figure><figcaption>${name}</figcaption><a href="${filename}"><img src="${filename}" alt="${name} ${mode}"></a></figure>`).join("");
  await writeFile(join(out, "comparison.html"), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>FRAYO 整页比较</title><style>body{font:16px system-ui;margin:24px}section{display:grid;grid-template-columns:repeat(4,minmax(100px,1fr));gap:12px}figure{margin:0}img{width:100%;height:auto}</style><h1>FRAYO Theme API 2.0</h1><h2>桌面</h2><section>${columns("desktop")}</section><h2>手机模拟</h2><section>${columns("mobile")}</section></html>`);
  await writeFile(join(out, "measurements.json"), JSON.stringify({ browser: browser.version(), result }, null, 2));
  console.log(`Compared ${result.length} complete pages. Verified API 1.0, v4 fallback and full rendition.`);
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
