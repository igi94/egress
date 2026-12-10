// Basemap checks: OpenFreeMap "Dark" through MapLibre under the simulation canvas, geographic alignment, WebGL fallback.
// By default the OpenFreeMap style is replaced by a local one-layer stub, so automated runs do not hit the public service.
// REAL=1 uses the real style and tiles (network needed). ENGINE=webkit for Playwright WebKit. Setup as browser_multimodal.mjs.
// An environment without WebGL 2 is reported as "not verified here"; it says nothing about real devices.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startServer } from "./static_server.mjs";
const require = createRequire(process.env.PW_DIR ? process.env.PW_DIR + "/" : import.meta.url);
const pw = require("playwright-core");
const engineName = process.env.ENGINE === "webkit" ? "webkit" : "chromium";
const real = process.env.REAL === "1";
const { server, base } = await startServer();
const browser = await pw[engineName].launch(engineName === "chromium" ? { executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ["--enable-unsafe-swiftshader"] } : {});
const STUB = JSON.stringify({ version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#0c0c0c" } }] });
const STYLE = "https://tiles.openfreemap.org/styles/dark";

async function open({ viewport = { width: 1280, height: 800 }, style = real ? "real" : "stub", noWebGL = false, territory = "monterosso" } = {}) {
  const page = await browser.newPage({ viewport, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
  const errors = [], requests = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => requests.push(r.url()));
  if (noWebGL) await page.addInitScript(() => { const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (type, ...rest) { return type === "webgl2" ? null : get.call(this, type, ...rest); }; });
  if (style === "stub") await page.route(STYLE, (r) => r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: STUB }));
  if (style === "offline") await page.route(/tiles\.openfreemap\.org/, (r) => r.abort());
  await page.goto(`${base}?t=${territory}`);
  await page.waitForFunction(() => document.querySelector("#status")?.textContent === "Ready", null, { timeout: 120000 });
  return { page, errors, requests };
}

// Largest distance, over a grid of coordinates, between where the simulation canvas and the basemap draw the same point.
const measure = (page) => page.evaluate(() => {
  const e = window.__egress, cv = document.querySelector("#map"), [clat, clon] = e.territory.center;
  let max = 0, points = 0;
  for (const dlat of [-0.02, -0.01, 0, 0.01, 0.02]) for (const dlon of [-0.03, -0.01, 0, 0.01, 0.03]) {
    const a = e.screenOf(clat + dlat, clon + dlon), b = e.basemapScreen(clat + dlat, clon + dlon);
    if (!b || a[0] < 0 || a[1] < 0 || a[0] > cv.clientWidth || a[1] > cv.clientHeight) continue;
    max = Math.max(max, Math.hypot(a[0] - b[0], a[1] - b[1])); points++;
  }
  const host = document.querySelector("#basemap").getBoundingClientRect(), box = cv.getBoundingClientRect();
  return { max, points, stretch: Math.max(Math.abs(cv.width / devicePixelRatio - cv.clientWidth), Math.abs(cv.height / devicePixelRatio - cv.clientHeight)),
    covers: host.top <= box.top + 0.5 && host.bottom >= box.bottom - 0.5 && host.left <= box.left + 0.5 && host.right >= box.right - 0.5 };
});
const settle = (page) => page.waitForTimeout(500);

let failed = null;
try {
  const webgl2 = await (async () => { const p = await browser.newPage(); const v = await p.evaluate(() => !!document.createElement("canvas").getContext("webgl2")); await p.close(); return v; })();
  if (!webgl2) console.log(`NOTE (${engineName}): this environment has no WebGL 2; map rendering and alignment are NOT verified here.`);
  else for (const [territory, viewport] of [["monterosso", { width: 1280, height: 800 }], ["villasimius", { width: 390, height: 844 }], ["paradise", { width: 1280, height: 800 }]]) {
    const { page, errors, requests } = await open({ territory, viewport });
    await page.waitForFunction(() => document.querySelector("#basemap").dataset.status === "ready", null, { timeout: 90000 });
    let worst = 0;
    const check = async (step) => {
      await settle(page);
      const m = await measure(page);
      assert.ok(m.points > 0, `${territory} ${step}: no comparison point on screen`);
      assert.ok(m.max <= 1.5, `${territory} ${step}: misaligned by ${m.max.toFixed(2)} px`);
      assert.ok(m.stretch <= 1, `${territory} ${step}: simulation canvas stretched by ${m.stretch} px`);
      assert.ok(m.covers, `${territory} ${step}: basemap does not cover the canvas`);
      worst = Math.max(worst, m.max);
    };
    await check("initial");
    await page.click("#zin"); await check("zoom in");
    const box = await page.locator("#map").boundingBox(), cx = box.x + box.width / 2, cy = box.y + box.height * 0.4;
    if (viewport.width >= 500) {
      await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 140, cy + 90, { steps: 6 }); await page.mouse.up(); await check("drag pan");
      await page.mouse.move(cx + 200, cy - 60); await page.mouse.wheel(0, -300); await check("off-centre wheel zoom");
    }
    await page.click("#zout"); await check("zoom out");
    await page.setViewportSize({ width: viewport.width - 40, height: viewport.height - 120 }); await check("window resize");
    await page.click("#zfit"); await check("back to study area");
    // The map never takes pointer events: nowhere on the stage is the topmost element part of the basemap (labels and controls may be).
    const hits = await page.evaluate(() => { const r = document.querySelector("#map").getBoundingClientRect(), ids = [];
      for (let i = 1; i < 6; i++) for (let j = 1; j < 6; j++) { const el = document.elementFromPoint(r.left + r.width * i / 6, r.top + r.height * j / 6); ids.push(el?.closest("#basemap") ? "basemap" : el?.id); }
      return { ids, events: getComputedStyle(document.querySelector("#basemap")).pointerEvents }; });
    assert.equal(hits.events, "none"); assert.ok(!hits.ids.includes("basemap")); assert.ok(hits.ids.includes("map"));
    const credit = await page.textContent("#attr");
    assert.match(credit, /OpenFreeMap/); assert.match(credit, /OpenMapTiles/); assert.match(credit, /OpenStreetMap/);
    await page.evaluate(() => { const a = document.querySelector("#alpha"); a.value = 40; a.dispatchEvent(new Event("input")); });
    assert.equal(await page.evaluate(() => document.querySelector("#basemap").style.opacity), "0.4");
    const outside = requests.filter((u) => !u.startsWith(base) && !u.startsWith("blob:") && !u.startsWith("data:"));
    assert.ok(outside.length > 0 && outside.every((u) => new URL(u).host === "tiles.openfreemap.org"), "only OpenFreeMap is contacted: " + outside.slice(0, 4).join(" "));
    assert.ok(outside.every((u) => !/[?&](key|token|apikey|access_token)=/i.test(u)), "no API keys");
    if (real) assert.ok(outside.some((u) => /\.pbf(\?|$)/.test(u) || /planet/.test(u)), "real vector tile source was requested");
    assert.deepEqual(errors, []);
    console.log(`${territory} ${viewport.width}px: basemap aligned, worst ${worst.toFixed(2)} px`);
    await page.close();
  }
  // Without WebGL 2: no map engine is loaded or contacted, the network stays on the dark stage.
  {
    const { page, errors, requests } = await open({ noWebGL: true });
    await page.waitForFunction(() => document.querySelector("#basemap").dataset.status === "unavailable");
    await settle(page);
    assert.ok(await page.isHidden("#basemap"));
    assert.ok(!requests.some((u) => /maplibre|openfreemap/.test(u)), "neither MapLibre nor tiles are requested");
    assert.ok(await page.evaluate(() => { const c = document.querySelector("#map"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; }) > 1000, "the simulation network is drawn");
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#stage")).backgroundColor), "rgb(11, 15, 20)");
    assert.match(await page.textContent("#attr"), /Road data © OpenStreetMap contributors/);
    assert.deepEqual(errors, []);
    console.log("No WebGL 2: network on the dark background, no map engine loaded");
    await page.close();
  }
  // Map service unreachable: the app still works and keeps the data credit.
  {
    const { page, errors } = await open({ style: "offline" });
    await page.waitForTimeout(3000);
    assert.notEqual(await page.getAttribute("#basemap", "data-status"), "ready");
    assert.match(await page.textContent("#attr"), /Road data/);
    assert.deepEqual(errors, []);
    console.log("Map service unreachable: app usable, no page errors");
    await page.close();
  }
  console.log(`Basemap browser tests passed (${engineName}, ${real ? "real OpenFreeMap" : "stub style"}${webgl2 ? "" : ", alignment not verified: no WebGL 2"}).`);
} catch (e) { failed = e; }
await browser.close(); server.kill();
if (failed) { console.error(failed); process.exit(1); }
