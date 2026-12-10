// Real before/after screenshots of the running app. Usage: PW_DIR=... CHROME_PATH=... node tests/ux_shots.mjs <web-dir> <out-dir> [chromium|webkit]
// Same scenario, viewport and scale for every run; map tiles are blocked (the public tile service is not used), so the dark map backdrop is the canvas only.
import { startServer } from "./static_server.mjs";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const [dir = "web", out = "shots", eng = "chromium"] = process.argv.slice(2);
const require = createRequire(process.env.PW_DIR ? process.env.PW_DIR + "/" : import.meta.url);
const pw = require("playwright-core"), engine = eng === "webkit" ? pw.webkit : pw.chromium;
mkdirSync(out, { recursive: true });
const { server, base } = await startServer(dir);
const browser = await engine.launch(eng === "chromium" ? { executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ["--enable-unsafe-swiftshader"] } : {});
const settle = (page) => page.waitForFunction(() => /^(Ready|Error)/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120000 });
const view = (page,v) => page.evaluate(v=>{const b=document.querySelector(`#mobileNav button[data-view="${v}"]`);if(document.querySelector("main").dataset.desktop==="true"&&["impact","assistant"].includes(v)&&b?.getAttribute("aria-pressed")==="true")b.click();b?.click();},v);
try {
  for (const [name, viewport] of [["320", { width: 320, height: 700 }], ["390", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]]) {
    const mobile = viewport.width < 500, ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 });
    const open = async (url) => { const page = await ctx.newPage(); await page.route(/tiles\.openfreemap\.org|openfreemap\.org/, (r) => r.abort()); await page.goto(base + url); return page; };
    const shot = (page, id) => page.screenshot({ path: `${out}/${eng}-${name}-${id}.png` });
    let page = await open(""); await page.waitForTimeout(2500); await shot(page, "01-home"); await page.close();
    page = await open("?t=monterosso&scenario=combined-disruption"); await settle(page); await page.waitForTimeout(800); await shot(page, "02-map");
    await view(page, "impact"); await page.waitForTimeout(500); await shot(page, "03-impact-cta");
    // Impact starts calculating without a click.
    await page.waitForSelector(".rs-card", { timeout: 90000 }); await page.waitForTimeout(400); await shot(page, "04-impact-result");
    await page.locator("[data-evidence-for]").first().click();
    await page.waitForSelector("#resilienceEvidence:not([hidden]) .ev-svg", { timeout: 90000 }); await page.waitForTimeout(400); await shot(page, "05-evidence");
    await page.evaluate(() => { document.querySelector("#resilienceEvidence").scrollTop = 600; }); await shot(page, "06-evidence-members");
    await page.getByRole("button",{name:"Back to the analysis"}).click();
    await view(page, "assistant"); await page.waitForTimeout(500); await shot(page, "07-assistant");
    await view(page, "graph"); await page.waitForTimeout(2500); await shot(page, "08-graph");
    await ctx.close();
  }
} finally { await browser.close(); server.kill(); }
console.log("screenshots in", out);
