// Real-browser checks for the multimodal / dark map / exposed-route work. Chromium by default; ENGINE=webkit uses Playwright WebKit.
// Setup (outside the repo): npm i playwright-core ; CHROME_PATH=/path/to/chrome PW_DIR=/dir/with/node_modules node tests/browser_multimodal.mjs
import assert from "node:assert/strict";
import {legacyFlood,legacyCombined} from "./preset_fixtures.mjs";
import { startServer } from "./static_server.mjs";
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_DIR ? process.env.PW_DIR + "/" : import.meta.url);
const pw = require("playwright-core");
const engine = process.env.ENGINE === "webkit" ? pw.webkit : pw.chromium;
const { server, base: serverBase } = await startServer();
const base = serverBase;
const browser = await engine.launch(engine === pw.chromium ? { executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ["--enable-unsafe-swiftshader"] } : {});
const shots = process.env.SHOTS;
async function open(url, viewport = { width: 1280, height: 800 }, disableWebGL=false) {
  const page = await browser.newPage({ viewport, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
  if(disableWebGL)await page.addInitScript(()=>{const original=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...args){if(/^webgl/.test(type)||type==="experimental-webgl")return null;return original.call(this,type,...args);};});
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route(/tiles\.openfreemap\.org/, (r) => r.abort());
  await page.goto(url);
  await page.waitForFunction(() => /^(Ready|Error)/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120000 });
  assert.equal(await page.textContent("#status"), "Ready");
  return { page, errors };
}
// pixels of a given colour on the map canvas (tolerance per channel)
const countColor = (page, rgb, tol = 24) => page.evaluate(([rgb, tol]) => {
  const c = document.querySelector("#map"), x = c.getContext("2d"), d = x.getImageData(0, 0, c.width, c.height).data;
  let n = 0; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - rgb[0]) < tol && Math.abs(d[i + 1] - rgb[1]) < tol && Math.abs(d[i + 2] - rgb[2]) < tol) n++;
  return n;
}, [rgb, tol]);
async function assertRoadUnion(page, expectRoadRailShared) {
  const {d, source} = await page.evaluate(()=>{const e=window.__egress;const key=k=>{const [a,b]=e.arcEnds(k);return `${Math.min(a,b)}:${Math.max(a,b)}`;};return {d:e.routeRenderInfo(),source:[...e.roadOptions().map((r,i)=>({id:`road-${i+1}`,keys:r.ks.map(key)})),{id:"rail",keys:(e.railAlternative()?.steps??[]).filter(s=>s.mode==="road").map(s=>key(s.k))}]};});
  const expected=new Map(),drawable=new Set();
  for(const s of source){assert.deepEqual(d.roads.filter(r=>r.id===s.id).flatMap(r=>r.keys),s.keys,`all source arcs preserved for ${s.id}`);for(const k of s.keys){if(!expected.has(k))expected.set(k,new Set());expected.get(k).add(s.id);}}
  for(const r of d.roads){assert.equal(r.points.length,r.keys.length?r.keys.length+1:0,"one original vertex per arc");for(let i=0;i<r.keys.length;i++){const a=r.points[i],b=r.points[i+1];if(a[0]!==b[0]||a[1]!==b[1])drawable.add(r.keys[i]);}}
  const keys=d.strokes.flatMap(r=>r.keys);assert.equal(keys.length,new Set(keys).size,"no duplicated road stroke at any zoom");assert.deepEqual([...keys].sort(),[...drawable].sort(),"every non-degenerate source road segment drawn exactly once");
  for(const r of d.strokes)for(const k of r.keys)assert.deepEqual([...r.ids].sort(),[...expected.get(k)].sort(),"exact source route membership, not inferred from proximity");
  const sourceShared=[...expected].filter(([k,ids])=>drawable.has(k)&&ids.has("rail")&&[...ids].some(id=>id.startsWith("road-")));
  const shared=d.strokes.filter(r=>r.ids.includes("rail")&&r.ids.some(id=>id.startsWith("road-")));
  assert.equal(shared.flatMap(r=>r.keys).length,sourceShared.length,"shared segments match the source routes exactly");
  assert.equal(sourceShared.length>0,expectRoadRailShared,`fixture road/rail overlap: ${sourceShared.length} shared segments`);
  assert.ok(shared.every(r=>r.style.dash.length===0),"one solid shared road, never alternating rail dash");return d;
}
try {
  const { page, errors } = await open(`${base}?t=monterosso&scenario=flood-2011`);
  // 1. one dark basemap; the map stays dark even when the map service cannot be reached
  assert.equal(await page.locator("#layerBtns").count(), 0, "a single basemap: no layer switcher");
  assert.equal(await page.evaluate(() => window.__egress ? true : false), true);
  const lum = await page.evaluate(() => { const c = document.querySelector("#map"), d = c.getContext("2d").getImageData(2, 2, 1, 1).data; return (d[0] + d[1] + d[2]) / 3; });
  assert.ok(lum < 40, "background is dark: " + lum);
  // 2. legend lists the exposure states
  await page.click("#mapLegend summary");
  const legend = await page.textContent(".map-symbols");
  for (const t of ["Route avoiding modeled hazards", "Route crossing a modeled hazard", "Normal route before obstacles", "Rail, ports, airports, bus"]) assert.ok(legend.includes(t), t);
  await page.click("#mapLegend summary");
  // 3. position inside the modeled flood area: no hazard-free route, so an exposed route is drawn in the high-contrast colour
  await page.evaluate(sc => { const e=window.__egress;e.loadScenario(sc);e.setOrigin(e.nearestTo(44.1465,9.654)); },legacyFlood);
  const state = await page.evaluate(() => window.__egress.routeAssessment());
  assert.equal(state.state, "exposed_only");
  assert.ok(await page.isVisible("#routeStatus"));
  assert.equal(await page.textContent("#routeStatus"),"Road blocked");
  assert.match(await page.getAttribute("#routeStatus","aria-label"),/No road route to any model exit avoids the modeled hazards.*not safe/);
  const pill=await page.locator("#routeStatus").boundingBox();assert.ok(pill.height<=48 && pill.width<=220,"compact map status");
  await page.evaluate(() => document.querySelector("#zfit").click());
  await page.evaluate(() => { const e = window.__egress; const [x, y] = e.screenOf(44.1465, 9.654); });
  const pink = await countColor(page, [255, 63, 164], 30), blue = await countColor(page, [62, 166, 255], 20);
  assert.ok(pink > 40, "exposed route visible in hot pink: " + pink);
  assert.ok(blue < 300, "only the origin marker is blue; no safe-route line is drawn when none exists: " + blue);
  if (shots) await page.screenshot({ path: `${shots}/${process.env.ENGINE ?? "chromium"}-exposed.png` });
  // 4. Impact lists transport with the theoretical-only caveat and rail not hit by the hazard
  await page.click("#routeStatus");
  await page.click('[data-impact-panel="mobility"]');
  assert.ok(await page.isVisible("#impactDetailsDialog"), "connection details open in the Impact modal");
  const impact = await page.textContent("#transportBody");
  assert.match(impact, /Rail/); assert.match(impact, /Vernazza/); assert.match(impact, /Road access is reduced/);
  assert.match(await page.textContent("#transportCard"), /services, timetables, capacity/);
  // every mapped item is reachable from Impact (nothing dropped) and exposed/interrupted ones are never inside the collapsed list
  const listing = await page.evaluate(() => ({ total: window.__egress.transportState().nodes.length, rows: document.querySelectorAll("#transportBody li[class^=t-]").length,
    affectedHidden: document.querySelectorAll("#transportBody .transport-all li.t-exposed, #transportBody .transport-all li.t-interrupted").length }));
  assert.equal(listing.rows, listing.total, "all mapped transport items are listed in Impact");
  assert.equal(listing.affectedHidden, 0, "exposed items remain first in the inventory, never in the secondary show-more list");
    assert.ok(await page.locator("#transportInventory").count()===1,"full infrastructure inventory is a secondary disclosure");
    assert.ok(await page.isVisible("#affectedTransport"),"affected infrastructure names stay visible before the collapsed inventory");
  await page.click("#closeImpactDetails");
  await page.click('[data-impact-panel="territory"]');
  assert.match(await page.textContent(".platform-notice"), /not for operational emergency response/);
  await page.click("#closeImpactDetails");
  // 5. Assistant answers locally with the caveat
  await page.evaluate(() => (()=>{const b=document.querySelector("#mobileNav [data-view=assistant]");if(document.querySelector("main").dataset.desktop==="true"&&b?.getAttribute("aria-pressed")==="true")b.click();b?.click();})());
  await page.getByText("What transport alternatives exist?").click();
  await page.waitForFunction(() => /Rail:/.test(document.querySelector("#aiOut")?.textContent ?? ""));
  const answer = await page.textContent("#aiOut");
  assert.match(answer, /not for operational emergency decisions/); assert.match(answer, /services, timetables, capacity/);
  assert.doesNotMatch(answer, /\bsafe route\b|trains? (runs?|departs?)/i);
  // 6. Graph shows transport sites without errors
  await page.evaluate(() => document.querySelector("#mobileNav [data-view=graph]")?.click());
  await page.waitForFunction(() => window.__egress.graphViewInfo().nodes > 0, null, { timeout: 60000 });
  const hasT = await page.evaluate(() => window.__egress.graphScreenOf("transport", "node/7472143603") !== null);
  assert.ok(hasT, "Vernazza station is a node in the Graph view");
  assert.deepEqual(errors, []);
  await page.close();
  // 7. a position outside the hazard keeps the blue route; normal route is dashed grey, not pink
  {
    const { page, errors } = await open(`${base}?t=monterosso&scenario=landslide`);
    await page.evaluate(() => { const e = window.__egress; e.setOrigin(e.nearestTo(44.1465, 9.654)); });
    assert.notEqual((await page.evaluate(() => window.__egress.routeAssessment())).state, "exposed_only");
    assert.ok(await page.evaluate(()=>window.__egress.state.route?.reachable&&window.__egress.railAlternative()?.rail_m>0),"both options present");
    const options=await page.evaluate(()=>window.__egress.roadOptions().length);
    const assertUnion=()=>assertRoadUnion(page,false);
    await assertUnion();
    assert.ok(options>=1&&options<=3);
    const dependency=await page.evaluate(()=>window.__egress.transportInformation().rail_alternative);
    assert.equal(await page.textContent("#routeStatus"),dependency?.shares_road_segments?"Road + rail · shared":`${options} road${options>1?"s":""} + rail`);
    await page.click("#zfit");await assertUnion();
    await page.click("#zin");await assertUnion();await page.click("#zout");await assertUnion();await page.click("#zfit");
    assert.ok(await page.isVisible("#roadRouteLabel"),"road label on fitted map");
    assert.ok(await page.isVisible("#railRouteLabel"),"rail label on fitted map");
    assert.match(await page.textContent("#roadRouteLabel"),/^1 · /);
    assert.equal(await page.locator("#roadRouteLabel").evaluate(e=>getComputedStyle(e).color),"rgb(62, 166, 255)");
    const originBefore=await page.evaluate(()=>window.__egress.state.origin);
    await page.click("#roadRouteLabel");assert.equal(await page.evaluate(()=>window.__egress.selectedRouteOption()),"road-1");
    assert.equal(await page.evaluate(()=>window.__egress.state.origin),originBefore,"label selection does not move origin");
    await page.click("#roadRouteLabel");
    for(const [id,rgb] of [["#roadRouteLabel2","rgb(166, 219, 104)"],["#roadRouteLabel3","rgb(237, 193, 108)"]])if(await page.isVisible(id)){assert.equal(await page.locator(id).evaluate(e=>getComputedStyle(e).color),rgb);await page.click(id);assert.ok(await page.evaluate(()=>window.__egress.selectedRouteOption()?.startsWith("road-")));await page.click(id);}
    await page.click("#railRouteLabel");assert.equal(await page.evaluate(()=>window.__egress.selectedRouteOption()),"rail");
    const selected=await assertUnion();assert.ok(selected.strokes.filter(s=>s.ids.includes("rail")).every(s=>s.style.alpha===1&&s.style.color==="#49e1c4"),"selected rail highlights shared road once");
    await page.click("#railRouteLabel");assert.equal(await page.evaluate(()=>window.__egress.selectedRouteOption()),null);
    const dep=await page.evaluate(()=>window.__egress.transportInformation().rail_alternative);
    assert.equal(await page.textContent("#railRouteLabel"),dep.shares_road_segments?"Rail · shared road":"Rail · theoretical");
    assert.equal(await page.locator("#routeLabels").evaluate(el=>getComputedStyle(el).pointerEvents),"none");
    assert.ok(await countColor(page,[73,225,196],14)>40,"rail alternative is drawn mint");
    if(shots)await page.screenshot({path:`${shots}/${process.env.ENGINE??"chromium"}-two-routes.png`});
    const normal=await assertUnion();assert.ok(normal.strokes.filter(s=>s.ids.length>1).every(s=>s.style.color==="#d1e4f6"),"shared road is neutral when no option is selected");
    if(normal.strokes.some(s=>s.ids.length===1&&s.ids[0]==="road-1"))assert.ok(await countColor(page, [62, 166, 255], 20) > 80, "exclusive open road route stays blue");
    if(options>=2)assert.ok(await countColor(page,[166,219,104],14)>25,"second road is lime green");
    if(options>=3)assert.ok(await countColor(page,[237,193,108],14)>25,"third road is amber");
    const pk = await countColor(page, [255, 63, 164], 30); assert.ok(pk < 40, "no exposed-route colour when a hazard-free route exists: " + pk);
    assert.deepEqual(errors, []);
    await page.close();
  }
  // 7b. Proven positive fixture: Monterosso Blank/centre origin used by native route capture (439 m shared).
  // The preceding Landslide/44.1465,9.654 fixture covers non-overlapping road/rail routes.
  for(const width of [320,390,1280]){
    const {page,errors}=await open(`${base}?t=monterosso&scenario=blank`,{width,height:width===320?568:844});
    const native=await page.evaluate(()=>{const e=window.__egress,c=e.territory.center;e.setOrigin(e.nearestTo(c[0],c[1]));const d=e.routeDependencyInfo({verify:true});return {verified:d?.native?.verified,shared:d?.rail?.with?.map(w=>w.access.shared_m+w.later.shared_m)??[]};});
    assert.equal(native.verified,true,"known positive fixture verified by Relate");assert.ok(native.shared.includes(439),"known shared distance from native capture");
    await page.click("#zfit");const initial=await assertRoadUnion(page,true);assert.ok(initial.strokes.some(s=>s.ids.length>1&&s.style.color==="#d1e4f6"),"shared stroke neutral by default");
    await page.click("#zin");await assertRoadUnion(page,true);if(shots)await page.screenshot({path:`${shots}/${process.env.ENGINE??"chromium"}-${width}-shared-zoom.png`});
    await page.click("#zout");await assertRoadUnion(page,true);await page.click("#zfit");
    if(width===1280){assert.ok(await page.isVisible("#railRouteLabel"),"rail label accessible at fit");await page.click("#railRouteLabel");const selected=await assertRoadUnion(page,true);assert.ok(selected.strokes.filter(s=>s.ids.includes("rail")).every(s=>s.style.alpha===1&&s.style.color==="#49e1c4"));await page.click("#railRouteLabel");await assertRoadUnion(page,true);}
    if(shots)await page.screenshot({path:`${shots}/${process.env.ENGINE??"chromium"}-${width}-shared-fit.png`});
    const positions=await page.evaluate(()=>{const e=window.__egress,o=e.state.origin,point=e.screenOf(...e.territory.center);const map=document.querySelector("#map").getBoundingClientRect();return [...document.querySelectorAll("#routeLabels button:not([hidden])")].map(b=>{const r=b.getBoundingClientRect();return {x:r.x-map.x,y:r.y-map.y,w:r.width,h:r.height};});});
    for(let i=0;i<positions.length;i++)for(let j=i+1;j<positions.length;j++){const a=positions[i],b=positions[j];assert.ok(a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y,"route label boxes do not overlap");}
    assert.deepEqual(errors,[]);await page.close();
  }
  // 8. phone: compact status fits beside legend and route labels never capture map gestures.
  for(const width of [320,390,430]){
    const {page,errors}=await open(`${base}?t=monterosso&scenario=landslide`,{width,height:width===320?568:844});
    await page.evaluate(()=>{const e=window.__egress;e.setOrigin(e.nearestTo(44.1465,9.654));});
    const box=await page.locator("#routeStatus").boundingBox(),legend=await page.locator("#mapLegend summary").boundingBox();
    assert.ok(box&&box.height<=48&&box.width<=220&&box.x>=0&&box.x+box.width<=legend.x,"compact status at "+width);
    await page.click("#routeStatus");await page.click('[data-impact-panel="mobility"]');assert.ok(await page.isVisible(".rail-route-detail"));await page.click("#closeImpactDetails");
    assert.deepEqual(errors,[]);await page.close();
  }
  // 9. phone: no horizontal overflow, transport card and route status readable
  for (const [vp, url] of [[{ width: 390, height: 844 }, `${base}?t=monterosso&scenario=flood-2011`], [{ width: 320, height: 568 }, `${base}?t=paradise`], [{ width: 390, height: 844 }, `${base}?t=villasimius&scenario=coastal-closure`]]) {
    const { page, errors } = await open(url, vp);
    await page.evaluate(() => { const e = window.__egress; const c = e.territory.center; e.setOrigin(e.nearestTo(c[0], c[1])); });
    for (const view of ["map", "graph", "impact", "assistant"]) {
      await page.evaluate((v) => document.querySelector(`#mobileNav [data-view=${v}]`)?.click(), view);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `no horizontal overflow in ${view} at ${vp.width}`);
    }
    await page.evaluate(() => (()=>{const b=document.querySelector("#mobileNav [data-view=impact]");if(document.querySelector("main").dataset.desktop==="true"&&b?.getAttribute("aria-pressed")==="true")b.click();b?.click();})());
    assert.ok(await page.isVisible("#mobilityFinding"));await page.click('[data-impact-panel="mobility"]');assert.ok(await page.isVisible("#transportBody"));await page.click("#closeImpactDetails");
    if (shots) { await page.screenshot({ path: `${shots}/${process.env.ENGINE ?? "chromium"}-${vp.width}-impact-${url.includes("paradise") ? "p" : url.includes("villa") ? "v" : "m"}.png` }); }
    assert.deepEqual(errors, []);
    await page.close();
  }
  // A graphics failure must not make the territorial relationships unavailable.
  {const {page,errors}=await open(`${base}?t=monterosso&scenario=combined-disruption`,{width:390,height:844},true);
    await page.evaluate(()=>document.querySelector("#mobileNav [data-view=graph]").click());await page.waitForSelector("#graphFallback:not([hidden])");
    assert.ok(await page.isVisible("#graphRetry"));await page.locator("#graphFallbackList .graph-list-button").first().click();await page.waitForSelector("#graphFallbackDetail:not([hidden]) h3");assert.match(await page.textContent("#graphFallbackDetail"),/Connected elements/);
    await page.getByRole("button",{name:"Show on map",exact:true}).click();assert.equal(await page.evaluate(()=>document.querySelector("main").dataset.view),"map");
    await page.evaluate(()=>document.querySelector("#mobileNav [data-view=graph]").click());await page.getByRole("button",{name:"‹ Back to elements",exact:true}).click();await page.selectOption("#graphFallbackKind","transport");assert.ok(await page.locator("#graphFallbackList .graph-list li").count()>0);await page.click("#graphRetry");await page.waitForSelector("#graphFallback:not([hidden])");assert.deepEqual(errors.filter(x=>!/WebGL|Failed to initialize|blendFunc/i.test(x)),[]);await page.close();}
  console.log(`Multimodal browser tests passed (${process.env.ENGINE ?? "chromium"}).`);
} finally { await browser.close(); server.kill(); }
