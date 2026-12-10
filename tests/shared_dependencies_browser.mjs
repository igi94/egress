// R07 in a real browser: the "Shared dependencies" disclosure of the route card (Impact). Chromium by default; ENGINE=webkit for Playwright WebKit.
// Setup: PW_DIR=/dir/with/node_modules CHROME_PATH=/path/to/chrome node tests/shared_dependencies_browser.mjs
import assert from "node:assert/strict";
import { startServer } from "./static_server.mjs";
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_DIR ? process.env.PW_DIR + "/" : import.meta.url);
const pw = require("playwright-core");
const engine = process.env.ENGINE === "webkit" ? pw.webkit : pw.chromium;
const { server, base } = await startServer();
const browser = await engine.launch(engine === pw.chromium ? { executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ["--enable-unsafe-swiftshader"] } : {});
let checks = 0; const ok = (c, m) => { checks++; assert.ok(c, m); };
try {
  for (const [name, viewport] of [["mobile-390", { width: 390, height: 844 }], ["narrow-320", { width: 320, height: 700 }], ["desktop", { width: 1280, height: 800 }]]) {
    const mobile = viewport.width < 500;
    const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile });
    const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route(/tiles\.openfreemap\.org/, (r) => r.abort());
    await page.goto(`${base}?t=monterosso&scenario=landslide`);
    await page.waitForFunction(() => /^(Ready|Error)/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120000 });
    await page.evaluate(() => (()=>{const b=document.querySelector("#mobileNav button[data-view=\"impact\"]");if(document.querySelector("main").dataset.desktop==="true"&&b?.getAttribute("aria-pressed")==="true")b.click();b?.click();})());
    await page.evaluate(() => { const e = window.__egress, c = e.territory.center; e.setOrigin(e.nearestTo(c[0], c[1])); });
    await page.waitForSelector("#sharedDeps", { state: "attached", timeout: 30000 });
    const live = await page.evaluate(() => JSON.stringify({ s: window.__egress.shareState(), h: window.__egress.state.hazards.map((h) => h.id), o: window.__egress.state.origin }));
    await page.click('[data-impact-panel="mobility"]');const summary = page.locator("#sharedDeps > summary");
    ok((await summary.boundingBox()).height >= 44, name + ": summary is a 44 px target");
    await summary.focus(); await page.keyboard.press("Enter");
    await page.waitForFunction(() => /Verified in Relate|Not verified in Relate/.test(document.querySelector("#sharedDeps")?.textContent ?? ""), null, { timeout: 30000 });
    const text = await page.textContent("#sharedDeps");
    ok(/Verified in Relate/.test(text) && !/Not verified/.test(text), name + ": native verification agrees: " + text.slice(0, 200));
    ok(/Modeled overlap/.test(text) && /Rail is a continuation of this road access, not a separate corridor/.test(text), name + ": rail access shares proven road segments");
    ok(/Not inferred: bridges, tunnels/.test(text) && /not proven physically independent/.test(text), name + ": limits are stated");
    ok(!/independent corridors proven|fully independent/i.test(text), "never claims independence");
    // the section survives the re-render of an update and stays open
    await page.evaluate(() => window.__egress.update());
    await page.waitForFunction(() => document.querySelector("#sharedDeps")?.open === true);
    ok(/Verified in Relate/.test(await page.textContent("#sharedDeps")), name + ": still verified after update");
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok(over <= 0, name + " no horizontal overflow");
    assert.equal(await page.evaluate(() => JSON.stringify({ s: window.__egress.shareState(), h: window.__egress.state.hazards.map((h) => h.id), o: window.__egress.state.origin })), live, "opening the section does not change the scenario");
    await page.click("#closeImpactDetails");
    const expected=await page.evaluate(()=>{const d=window.__egress.routeDependencyInfo();return Math.max(0,...d.pairs.map(p=>p.shared_m),...(d.rail?.with??[]).map(w=>w.access.shared_m+w.later.shared_m));});
    ok(expected>0&&await page.isVisible(".dependency-finding svg")&&(await page.textContent(".dep-distance")).includes(expected.toLocaleString()),"schematic shows measured common road segments");
    const external=[];await page.route(/api\.openai\.com|api\.anthropic\.com/,r=>{external.push(r.request().url());return r.abort();});
    await page.evaluate(()=>(()=>{const b=document.querySelector("#mobileNav button[data-view=\"assistant\"]");if(document.querySelector("main").dataset.desktop==="true"&&b?.getAttribute("aria-pressed")==="true")b.click();b?.click();})());
    ok(await page.isHidden("#aiQ"),"no keyless free-text entry");await page.locator('.aiChip[data-intent="shared"]').click();await page.waitForFunction(()=>document.querySelector("#aiGo").dataset.busy==="");
    ok((await page.textContent("#aiOut")).includes(expected.toLocaleString()+" m")&&/verified against Relate/.test(await page.textContent("#aiOut")),"guided answer agrees with native dependency figure");assert.deepEqual(external,[],"guided question makes no external AI requests");
    assert.deepEqual(errors, [], name + " console errors: " + errors.join("; "));
    await page.close();
  }
  console.log(`shared dependencies UI passed (${process.env.ENGINE ?? "chromium"}): ${checks} checks`);
} finally { await browser.close(); server.kill(); }
