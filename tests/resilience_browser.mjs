// T13 real-browser checks for the resilience UI (Chromium by default; ENGINE=webkit for Playwright WebKit, which is NOT real Safari).
// Setup: PW_DIR=/dir/with/node_modules CHROME_PATH=/path/to/chrome node tests/resilience_browser.mjs   SHOTS=/dir for screenshots
import assert from "node:assert/strict";
import {legacyFlood,legacyCombined} from "./preset_fixtures.mjs";
import { startServer } from "./static_server.mjs";
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_DIR ? process.env.PW_DIR + "/" : import.meta.url);
const pw = require("playwright-core");
const engine = process.env.ENGINE === "webkit" ? pw.webkit : pw.chromium;
const { server, base } = await startServer();
const browser = await engine.launch(engine === pw.chromium ? { executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ["--enable-unsafe-swiftshader"] } : {});
const shots = process.env.SHOTS, tag = process.env.ENGINE ?? "chromium";
let checks = 0; const ok = (c, m) => { checks++; assert.ok(c, m); };
async function open(url, viewport) {
  const mobile = viewport.width < 500;
  const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route(/tiles\.openfreemap\.org/, (r) => r.abort());
  await page.goto(url);
  await page.waitForFunction(() => /^(Ready|Error)/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120000 });
  assert.equal(await page.textContent("#status"), "Ready");
  return { page, errors };
}
const view = (page, v) => page.evaluate((v) => {
  const button=document.querySelector('#mobileNav button[data-view="'+v+'"]');
  // On desktop the two panel tabs are toggles, not exclusive destinations.
  if(document.querySelector("main").dataset.desktop==="true"&&["impact","assistant"].includes(v)&&button.getAttribute("aria-pressed")==="true")button.click();
  button.click();
}, v);
const overflow = (page) => page.evaluate(() => ({ doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, body: document.body.scrollWidth - document.body.clientWidth,
  panel: [...document.querySelectorAll("#panel,#impactSidebar,#resilienceEvidence,#resilienceCard")].map((e) => e.scrollWidth - e.clientWidth) }));
const smallTargets = (page, selector) => page.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(); return [e.textContent.trim().slice(0, 30), Math.round(r.width), Math.round(r.height)]; }).filter(([, w, h]) => w < 44 || h < 44), selector);
const snapshotState = (page) => page.evaluate(() => { const e = window.__egress; return JSON.stringify({ share: e.shareState(), hazards: e.state.hazards.map((h) => [h.id, h.ks, h.kind]), nodes: [...e.blkArray].reduce((n, v) => n + v, 0), arcs: [...e.closedEdges].reduce((n, v) => n + v, 0), origin: e.state.origin, dest: e.state.dest,
  flags: e.q("MATCH (a:Asset) WHERE a.isolated = true RETURN count(a) AS n")[0].n }); });
try {
  for (const [name, viewport] of [["mobile-390", { width: 390, height: 844 }], ["narrow-320", { width: 320, height: 700 }], ["desktop", { width: 1280, height: 800 }]]) {
    const { page, errors } = await open(`${base}?t=monterosso&scenario=combined-disruption`, viewport);
    const mobile = viewport.width < 900;
    // Opening Impact starts recovery automatically, without modifying the scenario.
    const before = await snapshotState(page);
    await view(page, "impact");
    ok(await page.isVisible("#resilienceCard"), name + " card visible");
    ok(await page.locator("#impactContent>section").count()===3&&await page.locator("#impactContent details[open]").count()===0,"three readable sections, no expandable inventories in Impact");
    await page.click('[data-impact-panel="territory"]');ok(await page.isVisible("#siteMetrics")&&await page.getAttribute("main","data-view")==="impact","impact breakdown stays in a single modal");ok(await page.locator("#closeImpactDetails").evaluate(e=>{const r=e.getBoundingClientRect();return r.width>=44&&r.height>=44;}),"close target at least 44 px");await page.click("#closeImpactDetails");
    ok(await page.locator("dialog[open]").count()===0,"details close without leaving Impact");
    if(shots)await page.screenshot({path:`${shots}/${tag}-${name}-impact-initial.png`});
    await page.waitForSelector(".rs-card", { timeout: 60000 });
    ok((await smallTargets(page, "#resilienceCard button, #resilienceCard select")).length === 0, name + " touch targets >= 44px");
    assert.equal(await snapshotState(page), before, "automatic calculation leaves scenario unchanged");
    const autoId=await page.evaluate(()=>window.__egress.lastResilience().id);
    await view(page,"map");await view(page,"impact");
    assert.equal(await page.evaluate(()=>window.__egress.lastResilience().id),autoId,"reopening reuses current analysis");
    ok(await page.isVisible(".rs-card"), "results shown");
    ok(!(await page.locator("#recoveryOptions").evaluate(e=>e.open)), "secondary recovery controls closed initially");
    // the UI shows exactly the numbers of the executed analysis
    const model = await page.evaluate(() => { const e = window.__egress, run = e.lastResilience(); const c = e.RI.rankCandidates(run.restoration.candidates, "buildings", { actionCount: 2 })[0]; return { rec: c.metrics.buildings.recovered_count, joint: c.metrics.buildings.joint_extra, computed: e.resilienceState().cache.stats.computed, ledger: run.ledger.status }; });
    const firstCard = await page.textContent(".rs-card");
    ok(firstCard.includes("+" + model.rec.toLocaleString()), `${name}: first card shows +${model.rec}: ${firstCard.slice(0, 120)}`);
    if (model.joint > 0) {ok(firstCard.includes(model.joint.toLocaleString()) && /only together/.test(firstCard), "joint-only statement");ok(await page.locator(".rs-card").first().evaluate(e=>e.querySelector(".rs-joint").getBoundingClientRect().top<e.querySelector(".rs-bars").getBoundingClientRect().top),"main joint finding precedes the comparison");}
    assert.equal(model.ledger, "verified");
    // JSON export carries the exact engine numbers and no live-scenario mutation
    await page.click("#impactAnalysisTools");
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export JSON" }).click()]);
    await page.click("#closeImpactDetails");
    const exported = JSON.parse(await (await import("node:fs/promises")).readFile(await download.path(), "utf8"));
    ok(exported.format === "egress-resilience-analysis" && exported.analysis_id === (await page.evaluate(() => window.__egress.lastResilience().id)) && exported.candidates.some((c) => c.action_ids.length === 2 && c.metrics.buildings.recovered_count === model.rec) && exported.ledger.status === "verified", name + " JSON export equals the analysis");
    // metric change reorders without recomputation
    await page.click("#recoveryOptions summary");await page.selectOption("#resMetric", "nodes");
    const after = await page.evaluate(() => window.__egress.resilienceState().cache.stats.computed);
    assert.equal(after, model.computed, "metric change does not rerun routing");
    await page.selectOption("#resMetric", "fuel");
    ok(/Unavailable|No modeled change/.test(await page.textContent(".rs-card")), "null / unavailable shown distinctly");
    await page.selectOption("#resMetric", "buildings");
    // A later assistant/engine analysis must not change the export attached to the displayed Impact run.
    const priorId = exported.analysis_id;
    await page.evaluate(async () => { const e=window.__egress; await e.runResilience({metric:"nodes",singlesOnly:true}); });
    await page.selectOption("#resMetric","nodes");
    await page.click("#impactAnalysisTools");
    const [download2]=await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name:"Export JSON"}).click()]);
    await page.click("#closeImpactDetails");
    const exported2=JSON.parse(await (await import("node:fs/promises")).readFile(await download2.path(),"utf8"));
    ok(exported2.analysis_id===priorId&&exported2.metric==="nodes","export remains tied to displayed run and selected measure");
    await page.selectOption("#resMetric","buildings");
    // combined effects view and mobile quality
    await page.selectOption("#resQuestion","interaction");
    ok(await page.isVisible(".rs-bars"), "combined effects chart");
    const noOverflow = await overflow(page);
    ok(noOverflow.doc <= 1 && noOverflow.body <= 1 && noOverflow.panel.every((v) => v <= 1), name + " no horizontal overflow " + JSON.stringify(noOverflow));
    ok((await smallTargets(page, "#resilienceCard button, #resilienceCard select, #resilienceCard summary")).length === 0, name + " touch targets after results");
    await page.selectOption("#resQuestion","pair");
    if (shots) await page.screenshot({ path: `${shots}/${tag}-${name}-impact.png` });
    // View on map: hypothetical preview, close returns to the same view, scenario untouched
    await page.locator("[data-evidence-for]").first().click();await page.waitForSelector("#analysisDialog[open] .ev-svg");
    assert.equal(await page.getAttribute("main","data-view"),"impact","opening a result does not change tabs");
    await page.getByRole("button", { name: "Preview on map",exact:true }).click();
    await page.waitForSelector("#mapPreview:not([hidden])");
    ok(/Hypothetical/.test(await page.textContent("#mapPreviewLabel")), "preview labelled hypothetical");
    ok(await page.evaluate(() => document.querySelector("main").dataset.view) === "map");
    if (shots) await page.screenshot({ path: `${shots}/${tag}-${name}-preview.png` });
    await page.click("#closePreview");await page.waitForSelector("#analysisDialog[open] .ev-svg");await page.getByRole("button",{name:"Back to the analysis"}).click();
    assert.equal(await page.evaluate(() => document.querySelector("main").dataset.view), "impact", "close returns to Impact");
    assert.equal(await snapshotState(page), before, "preview never changed the scenario");
    // Evidence: focused subgraph, queries closed by default, back returns to the analysis
    await page.evaluate(() => { document.querySelector(document.querySelector("main").dataset.desktop==="true"?"#impactSidebar":"#panel").scrollTop = 120; });
    await page.getByRole("button", { name: /^Evidence for/ }).first().click();
    await page.waitForSelector("#resilienceEvidence:not([hidden]) .ev-svg", { timeout: 60000 });
    ok(await page.isVisible(".ev-svg"), "evidence subgraph");
    ok(await page.locator(".ev-workspace > section").count()===2,"evidence diagram and exact member list share one responsive workspace");
    ok(await page.evaluate(() => document.querySelector("main").dataset.view) === "impact" && await page.isVisible("#analysisDialog"),"result details stay in Impact");
    ok(await page.locator("dialog[open]").count()===1,"one modal only");
    ok(await page.evaluate(() => !document.querySelector(".ev-queries").open), "raw Cypher closed by default");
    await page.click(".ev-queries summary");
    ok(/MATCH/.test(await page.textContent(".ev-cypher")), "executed Cypher visible after expanding");
    ok(/Executed/.test(await page.textContent(".ev-query")), "execution status shown");
    ok((await smallTargets(page, "#resilienceEvidence button, #resilienceEvidence summary")).length === 0, name + " evidence touch targets: " + JSON.stringify(await smallTargets(page, "#resilienceEvidence button, #resilienceEvidence summary")));
    const ev = await overflow(page); ok(ev.doc <= 1 && ev.panel.every((v) => v <= 1), name + " evidence no overflow");
    if (shots) { await page.evaluate(() => { document.querySelector("#resilienceEvidence").scrollTop = 0; }); await page.screenshot({ path: `${shots}/${tag}-${name}-evidence.png` }); }
    await page.getByRole("button", { name: "Back to the analysis" }).click();
    assert.equal(await page.evaluate(() => document.querySelector("main").dataset.view), "impact");
    ok(await page.isVisible(".rs-card"), "analysis restored after Back");
    ok(await page.evaluate(() => document.activeElement?.dataset?.evidenceFor !== undefined), "focus returns to the Evidence button");
    // ordinary map taps stay on the map
    await view(page, "map");
    const box = await page.locator("#map").boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    assert.equal(await page.evaluate(() => document.querySelector("main").dataset.view), "map", "a map tap never navigates away");
    // editing an obstacle makes the old result stale: nothing stale stays on screen
    await page.evaluate(() => { const e = window.__egress; e.addHazard("road", 0, 0, [0], "Late"); });
    await view(page, "impact");
    await page.waitForFunction(id=>window.__egress.lastResilience()?.id!==id&&!!document.querySelector("#resilienceBody .rs-card"),autoId,{timeout:60000});
    ok(await page.isVisible(".rs-card"), "changed scenario recalculated automatically");
    assert.deepEqual(errors, [], name + " no console errors: " + errors.join(" | "));
    await page.close();
  }
  // Assistant (no API key): local intents run the real engine; replies carry the engine's exact numbers; nothing changes the scenario
  {
    const { page, errors } = await open(`${base}?t=monterosso&scenario=combined-disruption`, { width: 1280, height: 800 });
    const before = await snapshotState(page);
    const out = await page.evaluate(async () => {
      const a = await window.__agent.demoAnswer("Which two interventions recover the most building access?", new AbortController().signal);
      const run = window.__egress.lastResilience(), top = window.__egress.RI.rankCandidates(run.restoration.candidates, "buildings", { actionCount: 2 })[0];
      const b = await window.__agent.demoAnswer("Do these obstacles have combined effects?", new AbortController().signal);
      const it = await window.__agent.demoAnswer("Quali ostacoli hanno effetti combinati?", new AbortController().signal);
      const singles=top.action_ids.map(id=>run.restoration.candidates.find(c=>c.action_ids.length===1&&c.action_ids[0]===id).metrics.buildings.recovered_count);return { text: a.text, rec: top.metrics.buildings.recovered_count, joint: top.metrics.buildings.joint_extra, singles, actions: a.actions, artifact:a.artifacts[0], combined: b.text, italian: it.text, ledger: run.ledger.status };
    });
    ok(out.text.includes(out.rec.toLocaleString()) && (out.joint === 0 || out.text.includes(out.joint.toLocaleString())) && out.artifact.format==="chart" && JSON.stringify(out.artifact.rows.map(r=>r[1]))===JSON.stringify([...out.singles,out.rec]), "assistant conclusion and chart match the exact joint and individual counts from the same run");
    ok(/Hypothetical/.test(out.text) && out.ledger === "verified", "assistant states the model is hypothetical; ledger verified");
    ok(out.actions.some((a) => a.kind === "resilience_preview"), "preview action offered");
    ok(/combined|together|No combined-only/i.test(out.combined) && /insieme|Nessuna/.test(out.italian), "combined answers in English and Italian");
    assert.equal(await snapshotState(page), before, "asking never changes the scenario");
    // malicious or forged identifiers never reach Relate queries or previews
    const bad = await page.evaluate(async () => { const r = []; for (const id of ["rc_xx", "x'}) DETACH DELETE n //", "ic_00000000000000"]) r.push(await window.__egress.resilienceEvidence({ analysis_id: window.__egress.lastResilience().id, candidate_id: id, metric: "buildings" })); return r.map((x) => !!x.error); });
    ok(bad.every(Boolean), "forged candidate ids rejected");
    assert.equal(await page.evaluate(() => window.__egress.q("MATCH (r:AnalysisRun) RETURN count(r) AS n")[0].n), 1, "ledger intact after forged requests");
    assert.deepEqual(errors, [], "assistant checks: no console errors: " + errors.join(" | "));
    await page.close();
  }
  // empty and single-obstacle states
  {
    const { page, errors } = await open(`${base}?t=villasimius&scenario=blank`, { width: 390, height: 844 });
    await view(page, "impact");
    ok(/No active obstacles/.test(await page.textContent("#resilienceBody")), "empty explanatory line");
    ok(!(await page.getByRole("button", { name: "Compare restorations" }).count()), "no analysis CTA without obstacles");
    await page.evaluate(() => { const e = window.__egress; e.addHazard("fire", e.nearestTo(39.1385, 9.5185), 450); });
    await view(page, "impact");
    // One obstacle: the single-removal result is computed automatically (no extra button since the Impact rebuild).
    await page.waitForSelector(".rs-card", { timeout: 60000 });
    ok(/If removed: Fire 1/.test(await page.textContent("#resilienceBody")), "single obstacle state");
    ok(!(await page.getByRole("button", { name: "Combined effects" }).count()), "no pair view with one obstacle");
    assert.deepEqual(errors, []); await page.close();
  }
  // Final UX review: F01 pair semantics, F02/F03 evidence navigation and views, F04 stop control, U01 home, U05 starters (real engine)
  {
    const { page, errors } = await open(`${base}?t=monterosso&scenario=combined-disruption`, { width: 390, height: 844 });
    await page.evaluate(sc=>window.__egress.loadScenario(sc),legacyCombined);
    const before = await snapshotState(page);
    // F01: an explicit pair request ranks pairs only; "up to two" may legitimately return a single first, and says so.
    const f01 = await page.evaluate(async () => {
      const a = window.__egress; const pairOnly = await a.assistantResilience.compare({ metric: "buildings", action_count: 2 }); const upTo = await a.assistantResilience.compare({ metric: "buildings", max_actions: 2 });
      const single = await a.assistantResilience.compare({ metric: "buildings", action_count: 1 });
      return { pair: pairOnly.results.map((r) => r.action_ids.length), pairTop: pairOnly.results[0].recovered, joint: pairOnly.results[0].joint_extra, upTo: upTo.results.map((r) => r.action_ids.length), single: single.results.map((r) => r.action_ids.length), req: pairOnly.requested_action_count };
    });
    ok(f01.pair.length > 0 && f01.pair.every((n) => n === 2) && f01.single.every((n) => n === 1) && f01.upTo.some((n) => n === 2), "F01 action_count=2 ranks pairs only, action_count=1 singles only: " + JSON.stringify(f01));
    ok(f01.pairTop === 149 && f01.joint === 61, "F01 Monterosso pair 149 / 61 only together: " + f01.pairTop + "/" + f01.joint);
    const single=await page.evaluate(async()=>{const a=window.__agent,e=window.__egress;const reply=await a.demoAnswer("Which obstacle should I remove?",new AbortController().signal);const run=e.lastResilience(),top=e.RI.rankCandidates(run.restoration.candidates,"nodes",{actionCount:1})[0];return {text:reply.text,count:top.metrics.nodes.recovered_count,chart:reply.artifacts[0],actions:reply.actions,id:top.candidate_id};});
    ok(single.chart?.format==="chart"&&single.chart.rows[0][1]===single.count&&single.actions.some(a=>a.candidate_id===single.id),"exact single-obstacle question uses actual Relate single result");
    const local = await page.evaluate(async () => (await window.__agent.demoAnswer("Which two obstacles restore the most building access when removed?", new AbortController().signal)).text);
    ok(/149/.test(local) && /61/.test(local) && / \+ /.test(local), "F01 local answer names a pair with 149 and 61: " + local.slice(0, 120));
    // U05: starters
    const chips = await page.evaluate(() => [...document.querySelectorAll(".aiChip")].filter((b) => !b.hidden).map((b) => b.textContent));
    ok(chips.length >= 7 && chips.some((c) => /Which two obstacles restore/.test(c)) && chips.some((c) => /combined effects/.test(c)) && chips.some((c) => /transport alternatives/.test(c)) && chips.some((c) => /What is affected/.test(c)), "U05 four starters: " + chips.join(" | "));
    // F02/F03: evidence page navigation keeps Graph, "Show on map" is explicit, Back to evidence restores page, view and selection
    await view(page, "impact");
    await page.waitForSelector(".rs-card", { timeout: 90000 }); // the analysis runs automatically
    ok(await page.locator(".rs-card").first().locator(".rs-bars .rs-bar").count() === 3, "U02 pair card shows single A, single B and both");
    const card = await page.textContent(".rs-card"); ok(/\+149/.test(card) && /\+73/.test(card) && /\+15/.test(card) && /61/.test(card), "U02 card carries 73/15/149 and 61 only together: " + card.slice(0, 200));
    await page.locator("[data-evidence-for]").first().click(); await page.waitForSelector("#resilienceEvidence:not([hidden]) .ev-svg", { timeout: 90000 });
    ok(await page.locator(".ev-member-pane").evaluate(d=>!d.open),"long exact list closed initially");await page.locator(".ev-member-pane > summary").click();
    ok(/Only together \(61\)/.test(await page.textContent(".ev-views")) && /All recovered \(149\)/.test(await page.textContent(".ev-views")), "F03 view filter shows 61 and 149");
    ok(/Showing 1–10 of 61 distinct/.test(await page.textContent(".ev-range")), "F03 range text: " + await page.textContent(".ev-range"));
    const ids1 = await page.$$eval(".ev-link", (n) => n.map((e) => e.dataset.member));
    await page.getByRole("button", { name: /^All recovered/ }).click(); await page.waitForFunction(() => /of 149 distinct/.test(document.querySelector(".ev-range")?.textContent ?? ""));
    const all1 = await page.$$eval(".ev-link", (n) => n.map((e) => e.dataset.member));
    ok(new Set([...ids1, ...all1]).size >= 10 && all1.length === 10 && all1.every(Boolean), "F03 all-recovered list is a distinct page of ids");
    ok(await page.locator(".ev-access-list summary").count()===1,"diagram has a keyboard/touch list alternative");
    await page.getByRole("button", { name: "Next" }).scrollIntoViewIfNeeded();const position=await page.locator(".ev-pager").boundingBox();const dialogBefore=await page.locator("#analysisDialog").boundingBox();
    await page.getByRole("button", { name: "Next" }).click(); await page.waitForFunction(() => /Page 2 of 15/.test(document.querySelector(".ev-pager")?.textContent ?? ""));
    const afterPosition=await page.locator(".ev-pager").boundingBox();const dialogAfter=await page.locator("#analysisDialog").boundingBox();ok(Math.abs(position.y-afterPosition.y)<=3&&Math.abs(dialogBefore.height-dialogAfter.height)<=1,"paging keeps the modal and reading position stable");
    ok(await page.locator(".ev-member-pane").evaluate(d=>d.open),"member list stays open");
    const member = page.locator(".ev-link").nth(1); const memberId = await member.getAttribute("data-member"); await member.click();
    ok(await page.isVisible("#evDetail") && await page.evaluate(() => document.querySelector("main").dataset.view) === "impact", "F02 selecting a member stays in the Impact modal and opens inline detail");
    await page.getByRole("button", { name: /^Show on map:/ }).click();
    ok(await page.evaluate(() => document.querySelector("main").dataset.view) === "map" && await page.isVisible("#evidenceReturn"), "F02 explicit Show on map, return control visible");
    await page.click("#evidenceReturn"); await page.waitForSelector("#resilienceEvidence:not([hidden]) #evDetail:not([hidden])", { timeout: 30000 });
    ok(/Page 2 of 15/.test(await page.textContent(".ev-pager")) && /All recovered \(149\)/.test(await page.textContent(".ev-views")) && await page.evaluate((id) => !!document.querySelector(`.ev-link[data-member="${id}"]`), memberId), "F02 Back to evidence: same page, view and member");
    ok(await page.evaluate(() => document.querySelector("#evDetail").textContent.includes("Show on map")), "F02 selection restored");
    assert.equal(await snapshotState(page), before, "evidence navigation never changed the scenario");
    await page.getByRole("button",{name:"Back to the analysis"}).click();
    // F04: during an answer the send control is Stop; stopping is explicit (not "scenario changed") and applies nothing
    await view(page, "assistant");
    ok(await page.evaluate(() => document.querySelector("#aiGo").getAttribute("aria-label")) === "Send message", "send control labelled");
    ok(/Local analysis/.test(await page.textContent("#assistantModeVisible")), "active assistant mode visible outside settings");
    const stopped = await page.evaluate(async () => {
      const go = document.querySelector("#aiGo");document.querySelector("#pairQuestion").click(); const label = go.getAttribute("aria-label"); go.click();
      await new Promise((r) => setTimeout(r, 1500));
      return { label, after: go.getAttribute("aria-label"), reply: [...document.querySelectorAll(".chat-assistant")].at(-1).textContent, busy: go.dataset.busy ?? "" };
    });
    ok(stopped.label === "Stop" && stopped.after === "Send message" && !stopped.busy && /^Stopped\./.test(stopped.reply), "F04 Stop aborts, restores Send and is not reported as a scenario change: " + JSON.stringify(stopped));
    assert.equal(await snapshotState(page), before, "stopped analysis changed nothing");
    // Real local answer and the exact candidate evidence, with a round trip back to the same assistant message.
    ok(await page.isHidden("#aiQ")&&await page.isDisabled("#aiQ"),"No free text in guided mode");if(shots)await page.screenshot({path:`${shots}/${tag}-guided-questions.png`});await page.click("#pairQuestion");
    await page.getByRole("button",{name:"Explore evidence",exact:true}).last().waitFor({timeout:90000});
    if(shots)await page.screenshot({path:`${shots}/${tag}-guided-answer.png`});
    await page.getByRole("button",{name:"Explore evidence",exact:true}).last().click();
    await page.waitForSelector("#resilienceEvidence:not([hidden]) .ev-svg",{timeout:90000});
    ok(/149 regain access/.test(await page.textContent(".ev-headline"))&&await page.getAttribute("main","data-view")==="assistant","assistant evidence uses the verified candidate without changing tabs");
    await page.getByRole("button",{name:"Back to Assistant",exact:true}).click();
    ok(await page.evaluate(()=>document.querySelector("main").dataset.view)==="assistant","evidence returns to assistant");
    assert.equal(await snapshotState(page),before,"assistant evidence is read-only");
    assert.deepEqual(errors, [], "F01-F04 checks: no console errors: " + errors.join(" | ")); await page.close();
  }
  // F02/F05: a run evicted from the three-run ledger gives a readable message, no unhandled error, no scenario change
  {
    const { page, errors } = await open(`${base}?t=monterosso&scenario=combined-disruption`, { width: 390, height: 844 });
    await view(page, "impact"); await page.waitForSelector(".rs-card", { timeout: 90000 }); // the analysis runs automatically
    const before = await snapshotState(page);
    await page.evaluate(async () => { const e = window.__egress; for (const metric of ["nodes", "services", "zones"]) await e.runResilience({ metric, singlesOnly: true }); });
    await page.locator("[data-evidence-for]").first().click();
    await page.waitForFunction(() => /no longer|Run (it|the analysis) again|scenario changed/i.test(document.querySelector("#resilienceBody")?.textContent ?? ""), null, { timeout: 30000 });
    ok(await page.evaluate(() => document.querySelector("main").dataset.view) === "impact", "evicted run keeps Impact and explains");
    ok(await page.locator("[data-evidence-for]").first().isEnabled(), "Evidence button re-enabled after the failure (retry possible)");
    assert.equal(await snapshotState(page), before, "failed evidence request changed nothing");
    assert.deepEqual(errors, [], "evicted-run checks: no console errors: " + errors.join(" | ")); await page.close();
  }
  // U01: home copy, no WASM/dataset load before a territory is chosen
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } }); const loaded = [];
    page.on("request", (r) => { if (/\.(wasm|rl)$|roads|assets\.json/.test(r.url())) loaded.push(r.url()); });
    await page.route(/openfreemap/, (r) => r.abort()); await page.goto(base);
    await page.waitForSelector("#territories .library-card");
    ok(/Discover hidden territorial dependencies/.test(await page.textContent("#libraryHero")) && /No AI key required/.test(await page.textContent("#libraryHero")), "U01 hero copy");
    ok(await page.locator("#territories .library-card").count() === 3, "U01 exactly three territory cards");
    assert.deepEqual(loaded, [], "U01 no engine or dataset loaded on Home: " + loaded.join(","));
    await page.click("#territories .library-card >> nth=0");
    await page.waitForSelector("#scenarios .library-card");
    ok(/Suggested first scenario|Combined case|Hypothetical|Historically/.test(await page.textContent("#scenarios")), "U01 preset subtitles");
    await page.close();
  }
  console.log(`Resilience browser checks passed on ${tag} (${checks} assertions; ${tag === "webkit" ? "Playwright WebKit, not real Safari" : "Chromium"})`);
} finally { await browser.close(); server.kill(); }
