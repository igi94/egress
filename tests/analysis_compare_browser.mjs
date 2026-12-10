// R06 in a real browser: "Recent analyses" disclosure inside the Resilience card, no new page.
// Setup: PW_DIR=/dir/with/node_modules CHROME_PATH=/path/to/chrome node tests/analysis_compare_browser.mjs   (ENGINE=webkit for Playwright WebKit)
import assert from "node:assert/strict";
import {legacyFlood,legacyCombined} from "./preset_fixtures.mjs";
import { startServer } from "./static_server.mjs";
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_DIR ? process.env.PW_DIR + "/" : import.meta.url);
const pw = require("playwright-core");
const engine = process.env.ENGINE === "webkit" ? pw.webkit : pw.chromium;
const { server, base } = await startServer();
const browser = await engine.launch(engine === pw.chromium ? { executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ["--enable-unsafe-swiftshader"] } : {});
let checks = 0; const ok = (c, m) => { checks++; assert.ok(c, m); };
const snapshot = (page) => page.evaluate(() => { const e = window.__egress; return JSON.stringify({ share: e.shareState(), hazards: e.state.hazards.map((h) => [h.id, h.ks, h.kind]), nodes: [...e.blkArray].reduce((n, x) => n + (x ? 1 : 0), 0), arcs: e.closedEdges.length ?? [...e.closedEdges].length,
  flags: e.q("MATCH (a:Asset) WHERE a.isolated = true RETURN count(a) AS n")[0].n, territorial: e.q("MATCH (n) WHERE NOT (n:AnalysisRun OR n:AnalysisCandidate OR n:AnalysisMetric OR n:AnalysisAction OR n:AnalysisSegment) RETURN count(n) AS n")[0].n }); });
try {
  for (const [name, viewport] of [["mobile-390", { width: 390, height: 844 }], ["narrow-320", { width: 320, height: 700 }], ["desktop", { width: 1280, height: 800 }]]) {
    const mobile = viewport.width < 500;
    const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile });
    const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route(/tiles\.openfreemap\.org/, (r) => r.abort());
    await page.goto(`${base}?t=monterosso&scenario=combined-disruption`);
    await page.waitForFunction(() => /^(Ready|Error)/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120000 });
    await page.evaluate(sc=>window.__egress.loadScenario(sc),legacyCombined);
    await page.evaluate(() => (()=>{const b=document.querySelector("#mobileNav button[data-view=\"impact\"]");if(document.querySelector("main").dataset.desktop==="true"&&b?.getAttribute("aria-pressed")==="true")b.click();b?.click();})());
    await page.waitForSelector(".rs-card", { timeout: 60000 });
    // one analysis: the disclosure exists but cannot compare yet
    await page.click("#impactAnalysisTools");
    ok(/Run a second analysis/.test(await page.textContent(".rs-recent")), name + ": explains that two analyses are needed");
    await page.click("#closeImpactDetails");
    const first = await page.evaluate(() => window.__egress.lastResilience().id);
    // change the scenario (remove one obstacle) and analyse again
    await page.evaluate(() => { const e = window.__egress; e.removeHazard(e.state.hazards[1].id); });
    await page.waitForSelector(".rs-card", { timeout: 60000 });
    const second = await page.evaluate(() => window.__egress.lastResilience().id);
    ok(first !== second, "two analyses");
    const before = await snapshot(page);
    await page.click("#impactAnalysisTools");
    ok((await page.locator(".rs-recent-item input").count()) === 2, name + ": both analyses listed");
    ok(await page.getByRole("button", { name: "Select two analyses" }).isDisabled(), "compare disabled until two are picked");
    // keyboard selection
    const boxes = page.locator(".rs-recent-item input");
    await boxes.nth(0).focus(); await page.keyboard.press("Space"); await boxes.nth(1).focus(); await page.keyboard.press("Space");
    await page.getByRole("button", { name: /Compare selected/ }).click();
    await page.waitForSelector(".rs-cmp-item", { timeout: 60000 });
    const list = await page.textContent(".rs-cmp-list");
    ok(/Remove one · Via Fegina \(\d\)/.test(list) && /A 73 → B 134 \(\+61\)/.test(list), name + ": aggregate change shown: " + list.slice(0, 160));
    ok(/Different scenarios/.test(await page.textContent(".rs-cmp-result")), "different background is stated");
    await page.getByRole("button", { name: /Compare members of/ }).click();
    await page.waitForSelector(".rs-cmp-sets", { timeout: 60000 });
    const sets = await page.textContent(".rs-cmp-sets");
    ok(/In both 73 · only earlier \(A\) 0 · only later \(B\) 61/.test(sets), name + ": exact set sizes: " + sets);
    ok(/73 \+ 0 = 73 in A, 73 \+ 61 = 134 in B/.test(await page.textContent(".rs-cmp-rel")), "native reconciliation line");
    await page.getByRole("button", { name: "Only B" }).first().click();
    await page.waitForSelector(".rs-cmp-members li", { timeout: 60000 });
    ok((await page.locator(".rs-cmp-members li").count()) === 10, "first page of 10 members");
    await page.getByRole("button", { name: /Show more \(10 of 61\)/ }).click();
    await page.waitForFunction(() => document.querySelectorAll(".rs-cmp-members li").length === 20);
    ok(/OpenStreetMap/.test(await page.locator(".rs-cmp-members li").first().textContent()), "members carry provenance");
    ok(/cmp_recovers_common_count/.test(await page.evaluate(() => document.querySelector(".rs-recent").textContent)), "native queries listed");
    // geometry: no overflow, targets >= 44px
    const over = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, card: [...document.querySelectorAll("#resilienceCard,.rs-recent")].map((e) => e.scrollWidth - e.clientWidth) }));
    ok(over.doc <= 0 && over.card.every((x) => x <= 0), name + " no horizontal overflow " + JSON.stringify(over));
    const small = await page.evaluate(() => [...document.querySelectorAll(".rs-recent button,.rs-recent summary")].filter((e) => e.offsetParent).map((e) => [e.textContent.trim().slice(0, 24), Math.round(e.getBoundingClientRect().height)]).filter(([, h]) => h < 44));
    ok(small.length === 0, name + " touch targets: " + JSON.stringify(small));
    assert.equal(await snapshot(page), before, name + ": comparison left the live scenario untouched");
    // metric change clears the stale comparison
    await page.click("#closeImpactDetails");await page.click("#recoveryOptions summary");await page.selectOption("#resMetric", "nodes");
    ok(!(await page.locator(".rs-cmp-result").count()), "a changed measure clears the previous comparison");
    assert.deepEqual(errors, [], name + " console errors: " + errors.join("; "));
    await page.close();
  }
  console.log(`analysis comparison UI passed (${process.env.ENGINE ?? "chromium"}): ${checks} checks`);
} finally { await browser.close(); server.kill(); }
