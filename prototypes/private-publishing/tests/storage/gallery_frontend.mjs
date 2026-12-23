import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { launchBrowser } from './gallery_browser_harness.mjs';

const dist = resolve(process.argv[2] ?? 'visitor-web/dist');
const benchmarkOnly = process.argv.includes('--measure');
const screenshots = process.env.FRAYO_GALLERY_SCREENSHOTS;
const site = '00000000-0000-4000-8000-000000000001';
const gallery = '00000000-0000-4000-8000-000000000002';
const friend = '00000000-0000-4000-8000-000000000003';
const fixtureImage = process.env.FRAYO_GALLERY_FIXTURE_IMAGE;
const image = fixtureImage ? await readFile(fixtureImage) :
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6WImZwAAAAASUVORK5CYII=', 'base64');
const sitePath = `/gallery/sites/${site}`;
const wall = `${sitePath}/galleries/${gallery}`;
const api = `/api/v1/visitor/sites/${site}`;
const meta = { id: gallery, name: 'Public QA', audience: 'public', revision: 1 };
const siteMeta = { id: site, name: 'Gallery QA', modules: [] };
const requests = [];
const failOnce = new Set();
let active = 0;
let peak = 0;
const imageURL = (id, role) => `/mock-media/${id}/${role}`;
const photos = Array.from({ length: 72 }, (_, i) => {
  const id = `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`;
  return { id, caption: `Photo ${i + 1}`, tags: [], renditions: Object.fromEntries(
    [['thumbnail', 480], ['display', 1280], ['full', 2560]].map(([role, width]) =>
      [role, { url: imageURL(id, role), width, height: i % 3 === 0 ? width : Math.round(width * 0.65) }]),
  ) };
});

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

const server = createServer(async (request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://test');
  requests.push(pathname);
  if (pathname.startsWith('/mock-media/')) {
    active++;
    peak = Math.max(peak, active);
    await new Promise(done => setTimeout(done, 150));
    active--;
    if (failOnce.delete(pathname)) return json(response, 503, {});
    if (!benchmarkOnly && pathname === imageURL(photos[1].id, 'thumbnail')) return json(response, 503, {});
    response.writeHead(200, { 'Content-Type': fixtureImage ? 'image/jpeg' : 'image/png', 'Cache-Control': 'private, no-cache', ETag: '"fixture"' });
    return response.end(image);
  }
  if (pathname === '/api/v1/visitor/session') return json(response, 401, {});
  if (pathname === '/api/v1/visitor/sites') return json(response, 200, [siteMeta]);
  if (pathname === api) return json(response, 200, siteMeta);
  if (pathname === `${api}/galleries`) return json(response, 200, { items: [{ ...meta, cover: {
    src: photos[0].renditions.display, thumbnail: photos[0].renditions.thumbnail,
  } }], next: null });
  if (pathname === `${api}/galleries/${gallery}`) return json(response, 200, searchParams.get('include_items') === 'true'
    ? { ...meta, firstPage: { items: photos.slice(0, 24), next: 24, revision: 1 } } : meta);
  if (pathname === `${api}/galleries/${gallery}/items`) {
    const offset = Number(searchParams.get('offset') ?? 0);
    const items = photos.slice(offset, offset + 24);
    return json(response, 200, { items, revision: 1, next: offset + 24 < photos.length ? offset + 24 : null });
  }
  if (pathname.startsWith(`${api}/galleries/${gallery}/items/`)) {
    const index = photos.findIndex(entry => pathname.endsWith(entry.id));
    return index >= 0 ? json(response, 200, {
      ...photos[index], previous: photos[index - 1]?.id, next: photos[index + 1]?.id,
      capture: { camera: 'Fixture Camera' },
    }) : json(response, 404, {});
  }
  if (pathname.startsWith('/api/')) return json(response, 404, {});
  const asset = /^\/gallery\/assets\/([\w.-]+)$/.exec(pathname)?.[1];
  try {
    const body = await readFile(asset ? resolve(dist, 'assets', asset) : resolve(dist, 'index.html'));
    const types = { '.js': 'application/javascript', '.css': 'text/css' };
    response.writeHead(200, {
      'Content-Type': asset ? types[extname(asset)] : 'text/html',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self';",
    });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});

const browser = await launchBrowser();
try {
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1440, height: 980 }, deviceScaleFactor: 2 });
  const firstPhoto = () => page.locator(`#photo-${photos[0].id} img`);
  await page.goto(origin + sitePath);
  await page.locator('.folio img').first().evaluate(element => element.decode());
  if (benchmarkOnly) {
    if ((await page.locator('.folio img').first().getAttribute('src')).endsWith('/thumbnail')) {
      await page.locator('.featured-cover-upgrade .thumbnail-ready').waitFor();
    }
    const siteReads = requests.filter(path => path === api).length;
    await page.goto(origin + wall);
    const beforeScroll = await firstPhoto().evaluate(async element => {
      await element.decode();
      return { firstTileMs: Math.round(performance.now()), firstTileRole: element.currentSrc.split('/').at(-1) };
    });
    const visibleTile = page.locator(`#photo-${photos[18].id}`);
    const scrollStart = performance.now();
    const before = requests.length;
    await visibleTile.scrollIntoViewIfNeeded();
    await visibleTile.locator('img').evaluate(element => element.decode());
    const measurements = { ...beforeScroll, siteReads, scrollTileMs: Math.round(performance.now() - scrollStart),
      scrollRequests: requests.slice(before).filter(path => path.startsWith('/mock-media/')).length,
      firstPageRequests: requests.filter(path => path === `${api}/galleries/${gallery}/items`).length, peak };
    console.log(JSON.stringify(measurements));
  } else {
    assert.equal(requests.filter(path => path === api).length, 1, 'Site info should be requested once');
    assert(requests.includes(imageURL(photos[0].id, 'thumbnail')), 'Cover should begin with its thumbnail');
    await page.locator('.featured-cover-upgrade .thumbnail-ready').waitFor();
    const beforeFriends = requests.length;
    await page.goto(origin + `${sitePath}/galleries/${friend}/photos/${photos[0].id}`);
    await page.getByRole('heading', { name: '暂时无法浏览' }).waitFor();
    assert(!requests.slice(beforeFriends).some(path => path.startsWith('/mock-media/')));
    const beforeWall = requests.length;
    await page.goto(origin + wall);
    await firstPhoto().evaluate(element => element.decode());
    assert(!requests.includes(`${api}/galleries/${gallery}/items`), 'Included first page must not also be fetched');
    await page.locator('.thumbnail-unavailable').first().waitFor();
    assert((await page.locator('.photos a').count()) === 24, 'Initial API page must stay bounded');
    const first = requests.slice(beforeWall).filter(path => path.startsWith('/mock-media/')).length;
    assert(first < 24, 'Off-screen photos should not all start loading');
    assert(requests.slice(beforeWall).filter(path => path.startsWith('/mock-media/')).every(path => path.endsWith('/thumbnail')));
    await page.getByRole('button', { name: '网格' }).click();
    await page.locator('.photos.grid').waitFor();
    await page.getByRole('button', { name: '瀑布流' }).click();
    await page.locator('.photos.masonry').waitFor();
    const visibleAfterScroll = page.locator('.photos a').nth(18);
    const scrollStart = performance.now();
    const beforeScroll = requests.length;
    await visibleAfterScroll.scrollIntoViewIfNeeded();
    await visibleAfterScroll.locator('img').evaluate(element => element.decode());
    const scrollRequests = requests.slice(beforeScroll).filter(path => path.startsWith('/mock-media/')).length;
    const scrollDecodeMs = Math.round(performance.now() - scrollStart);
    assert(scrollRequests > 0);
    await page.getByRole('button', { name: '更多作品' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.photos a').length === 48);
    const peakWallRequests = peak;
    assert(peakWallRequests <= 3, `At most three outstanding wall requests, got ${peakWallRequests}`);
    await page.locator('.photos a').first().click();
    await page.locator('.photo-preview img:not(.detail-placeholder)').evaluate(element => element.decode());
    assert(requests.some(path => path.endsWith('/display')));
    assert(!requests.some(path => path.endsWith('/full')));
    await page.getByRole('button', { name: '查看高清' }).click();
    await page.locator('.photo-preview.enlarged .detail-source').evaluate(element => element.decode());
    assert(requests.some(path => path.endsWith('/full')));
    await page.getByText('拍摄信息', { exact: true }).click();
    await page.getByText('Fixture Camera', { exact: true }).waitFor();
    await page.getByRole('button', { name: '放大' }).click();
    await page.waitForFunction(() => Number(new DOMMatrix(getComputedStyle(document.querySelector('.yarl__slide_wrapper')).transform).a) > 1);
    await page.getByRole('button', { name: '缩小' }).click();
    await page.getByRole('button', { name: '全屏', exact: true }).click();
    await page.waitForFunction(() => Boolean(document.fullscreenElement));
    await page.getByRole('button', { name: '退出全屏', exact: true }).click();
    await page.waitForFunction(() => !document.fullscreenElement);
    if (screenshots) {
      await mkdir(screenshots, { recursive: true });
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.detail-source')).opacity === '1');
      await page.screenshot({ path: resolve(screenshots, 'gallery-viewer-desktop.png'), fullPage: true });
    }
    const photo25 = photos[24];
    failOnce.add(photo25.renditions.display.url);
    await page.goto(`${origin}${wall}/photos/${photo25.id}`);
    await page.getByText('无法加载照片。').waitFor();
    await page.getByRole('button', { name: '重新加载' }).click();
    await page.locator('.detail-source').evaluate(element => element.decode());
    failOnce.add(photo25.renditions.full.url);
    await page.getByRole('button', { name: '查看高清' }).click();
    await page.getByRole('button', { name: '查看标准图片' }).click();
    await page.locator('.detail-source').evaluate(element => element.decode());
    await page.keyboard.press('Escape');
    await page.waitForFunction(id => document.activeElement?.id === `photo-${id}`, photo25.id);
    assert.equal(new URL(page.url()).hash, `#photo-${photo25.id}`);
    assert(await page.locator(`#photo-${photo25.id}`).evaluate(element => {
      const { top, bottom } = element.getBoundingClientRect();
      return top < innerHeight && bottom > 0;
    }));

    const mobile = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
    await mobile.goto(`${origin}${wall}/photos/${photo25.id}`);
    await mobile.locator('.detail-source').evaluate(element => element.decode());
    if (screenshots) {
      await mobile.waitForFunction(() => getComputedStyle(document.querySelector('.detail-source')).opacity === '1');
      await mobile.screenshot({ path: resolve(screenshots, 'gallery-viewer-mobile.png'), fullPage: true });
    }
    const imageBox = await mobile.locator('.detail-source').boundingBox();
    const touch = await mobile.context().newCDPSession(mobile);
    const y = Math.round(imageBox.y + imageBox.height / 2);
    for (const [type, touchPoints] of [
      ['touchStart', [{ x: 255, y }]], ['touchMove', [{ x: 205, y }]],
      ['touchMove', [{ x: 85, y }]], ['touchEnd', []],
    ]) {
      await touch.send('Input.dispatchTouchEvent', { type, touchPoints });
    }
    await mobile.waitForURL(`**/photos/${photos[25].id}`);
    await mobile.close();
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(origin + wall);
    await page.reload();
    await firstPhoto().evaluate(element => element.decode());
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log(`PASS Chromium ${browser.version()}: 72-item fixture, paging, scroll, viewport, request cap, rendition policy, fallback, layouts, detail, Friends denial, Zoom, Fullscreen, CaptureInfo, display retry, full fallback, paginated anchor recovery, mobile swipe`);
    console.log(JSON.stringify({ initialRequests: first, scrollRequests, scrollDecodeMs, peakWallRequests }));
  }
} finally {
  await browser.close();
  await new Promise(done => server.close(done));
}
