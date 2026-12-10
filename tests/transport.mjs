// Real Relate WASM + the real app.js with a minimal DOM stub, run per territory.
// Usage (repository root): TERRITORY=villasimius node tests/wasm.mjs   (default: paradise)
// Invariants are generic: no hard-coded counts, everything is compared with the dataset files themselves.
import assert from "node:assert/strict";
import {legacyFlood,legacyCombined} from "./preset_fixtures.mjs";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { fixtureFiles, testFixture } from "./dependency_fixture.mjs";
const TERRITORY = process.env.TERRITORY ?? "paradise";
const elements = new Map(), noop = () => {};
const context = new Proxy({}, {get:(_, key) => key === "createRadialGradient" ? () => ({addColorStop:noop}) : noop});
function element() {
  return {style:{}, dataset:{}, children:[], clientWidth:0, clientHeight:0, textContent:"", innerHTML:"", hidden:false,
    classList:{toggle:noop, remove:noop, add:noop}, focus:noop, append:noop, setAttribute:noop, removeAttribute:noop, addEventListener:noop, querySelectorAll:()=>[], querySelector:element,
    getContext:()=>context, replaceChildren(...children){this.children=children}};
}
globalThis.document = {addEventListener:noop,title:"",querySelector(s){if(!elements.has(s)) elements.set(s,element());return elements.get(s)},querySelectorAll:()=>[],createElement:element};
globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
globalThis.matchMedia = () => ({matches:false});
globalThis.location = {hash:"", search:`?t=${TERRITORY}`, pathname:"/"};
globalThis.sessionStorage = {removeItem:noop};
globalThis.addEventListener = noop;
globalThis.dispatchEvent = noop;
globalThis.requestAnimationFrame = (fn) => { queueMicrotask(fn); return 1; };
globalThis.fetch = async (input) => {
  const name = input instanceof URL ? input.pathname : 'web/'+input.slice(2);
  if (Object.hasOwn(overrides, name.slice(4))) return Response.json(overrides[name.slice(4)]);
  try { return new Response(await readFile(name), {headers: {'Content-Type': name.endsWith('.wasm') ? 'application/wasm' : 'application/json'}}); }
  catch { return new Response("not found", {status: 404}); }
};
const read = async (f) => JSON.parse(await readFile(`web/data/territories/${TERRITORY}/${f}`));
const manifest = await read("manifest.json"), graph = await read(manifest.files.roads), scenarios = await read(manifest.files.scenarios);
const overrides = process.env.DEPENDENCY_FIXTURE ? fixtureFiles(TERRITORY, manifest) : {};
const begin = performance.now();
const { start: startApp } = await import(pathToFileURL(process.cwd() + "/web/app.js"));
await startApp();
assert.equal(elements.get("#status").textContent, "Ready");
console.log(`[${TERRITORY}] WASM boot`,Math.round(performance.now()-begin),"ms");
if (process.env.DEPENDENCY_FIXTURE) { await testFixture(__egress); process.exit(0); }
const {q,setOrigin,nearestTo,loadScenario,findScenario} = __egress;
const count = (query) => q(query)[0].n;
const tr = await read(manifest.files.transport);
const tinfo = () => __egress.transportInformation();
// 1. Relate holds the transport package exactly.
assert.equal(count("MATCH (t:TransportNode) RETURN count(t) AS n"), tr.nodes.length);
assert.equal(count("MATCH (r:RailNode) RETURN count(r) AS n"), tr.rail.nodes.length);
assert.equal(count("MATCH (:RailNode)-[r:RAIL]->(:RailNode) RETURN count(r) AS n"), tr.rail.edges.length);
assert.equal(count("MATCH (:TransportNode)-[r:ROAD_ACCESS]->(:Junction) RETURN count(r) AS n"), tr.nodes.reduce((a, n) => a + n.access.length, 0));
assert.equal(count("MATCH (:TransportNode)-[r:ON_RAIL]->(:RailNode) RETURN count(r) AS n"), tr.nodes.filter((n) => n.rail).reduce((a, n) => a + 1 + (n.rail.also?.length ?? 0), 0));
assert.equal(count("MATCH (:Dataset)-[:HAS_TRANSPORT]->(t:TransportNode) RETURN count(t) AS n"), tr.nodes.length);
assert.equal(count("MATCH (t:TransportNode)-[:FROM_SOURCE]->(:Source {id:'osm'}) RETURN count(t) AS n"), tr.nodes.length);
for (const n of tr.nodes) assert.equal(n.theoretical, undefined, "no service fields in data");
// 2. Blank scenario: nothing exposed, nothing cut, never an operating-service claim.
const blank = scenarios.find((s) => s.type === "blank");
loadScenario(findScenario(blank.id));
let t = tinfo();
assert.equal(t.available, tr.nodes.length > 0 || tr.rail.edges.length > 0);
assert.match(t.notice, /services, timetables, capacity/);
if (t.available) {
  assert.equal(t.rail.edges_cut_by_modeled_hazards, 0);
  assert.equal(count("MATCH (t:TransportNode) WHERE t.exposed = true RETURN count(t) AS n"), 0);
  assert.equal(count("MATCH ()-[r:RAIL]->() WHERE r.blocked = true RETURN count(r) AS n"), 0);
  assert.ok(t.items.every((n) => n.theoretical_only === true && n.alternative === false), "no position: nothing is an alternative");
}
// 3. Every preset: Relate state equals the in-memory evaluation, and road results are not altered by the transport layer.
for (const sc of scenarios.filter((s) => s.type !== "blank")) {
  loadScenario(findScenario(sc.id));
  const origins = [sc.origin, [__egress.territory.center[0], __egress.territory.center[1]]].filter(Boolean);
  for (const o of origins) {
    setOrigin(nearestTo(o[0], o[1]));
    const ev = __egress.transportState();
    if (!ev) continue;
    const exposedRelate = count("MATCH (t:TransportNode) WHERE t.exposed = true RETURN count(t) AS n");
    assert.equal(exposedRelate, ev.nodes.filter((n) => n.exposed_by.length).length, `${sc.id}: exposure synced to Relate`);
    assert.equal(count("MATCH ()-[r:RAIL]->() WHERE r.blocked = true RETURN count(r) AS n"), ev.blockedEdges ? ev.blockedEdges.reduce((a, b) => a + b, 0) : 0, `${sc.id}: rail cuts synced`);
    assert.equal(count("MATCH (t:TransportNode) WHERE t.alternative = true RETURN count(t) AS n"), ev.nodes.filter((n) => n.alternative).length);
    // an alternative is never inside a hazard and, for rail, always continuous
    for (const n of ev.nodes) if (n.alternative) { assert.equal(n.exposed_by.length, 0); if (n.mode === "rail") assert.equal(n.rail.continues, true); assert.notEqual(n.road, "unreachable"); }
    const info = __egress.scenarioInformation();
    assert.ok(["unaffected", "alternative", "exposed_only", "no_path", "rail_alternative"].includes(info.route_assessment.state));
    assert.match(info.platform_notice, /not for operational emergency response/);
    // route assessment is consistent with the unchanged route model
    if (info.route_assessment.state === "exposed_only") { assert.equal(info.mobility.current, null); assert.ok(info.route_assessment.exposed_m >= 0); }
  }
}
// 4. Monterosso: roads cut around the user, railway line not hit by the modeled hazard (the key case).
if (TERRITORY === "monterosso") {
  assert.equal(findScenario("flood-2011").hazards[0].kind,"flood");
  const floodPreset=legacyFlood;
  loadScenario(floodPreset);
  assert.equal(count("MATCH (h:Hazard {kind:'flood'}) RETURN count(h) AS n"),1);
  const floodClosed=Array.from(__egress.closedEdges),floodBlocked=Array.from(__egress.blkArray),floodRail=Array.from(__egress.transportState().blockedEdges);
  loadScenario({...floodPreset,hazards:floodPreset.hazards.map(h=>({...h,kind:"zone"}))});
  assert.deepEqual(Array.from(__egress.closedEdges),floodClosed,"flood preserves zone road footprint");
  assert.deepEqual(Array.from(__egress.blkArray),floodBlocked);
  assert.deepEqual(Array.from(__egress.transportState().blockedEdges),floodRail,"flood preserves rail cuts");
  loadScenario(floodPreset);
  setOrigin(nearestTo(44.1465, 9.654)); // inside the modeled flood area: no road exit remains
  t = tinfo();
  const info = __egress.scenarioInformation();
  assert.equal(info.route_assessment.state, "exposed_only");
  assert.equal(info.route_assessment.origin_in_hazard, true);
  assert.equal(info.route_assessment.target, "exits");
  assert.ok(info.route_assessment.exposed_m <= info.route_assessment.length_m && info.route_assessment.exposed_m + info.route_assessment.closed_m <= info.route_assessment.involved_m + 1 && info.route_assessment.involved_m <= info.route_assessment.length_m)
  console.log("[monterosso] flood-2011 least-exposure path", JSON.stringify(info.route_assessment));
  assert.equal(info.mobility.reachable_exits, 0);
  // The same situation with a chosen destination is worded as "no route to the destination", not "to the exits".
  __egress.setDest(__egress.nearestTo(44.1485, 9.6735));
  const toDest = __egress.scenarioInformation();
  assert.equal(toDest.route_assessment.target, "destination");
  assert.ok(["exposed_only", "no_path"].includes(toDest.route_assessment.state));
  assert.match(toDest.mobility.explanation ?? "", /selected destination/);
  __egress.setDest(-1);
  assert.equal(__egress.scenarioInformation().route_assessment.target, "exits");
  assert.equal(t.road_exits_reachable, 0);
  assert.equal(t.rail_alternative,null,"cannot board from the modeled flooded origin");
  const st = Object.fromEntries(__egress.transportState().nodes.map((n) => [n.id, n]));
  assert.equal(st["node/7472143593"].status, "exposed", "Monterosso station sits inside the 350 m modeled area");
  assert.ok(t.rail.edges_cut_by_modeled_hazards > 0);
  for (const sid of ["node/7472143603", "node/7472159376", "node/7472186134", "node/7472007553"]) {
    assert.equal(st[sid].exposed_by.length, 0, sid + " outside the hazard");
    assert.equal(st[sid].rail.continues, true, sid + " rail line to the study-area boundary not cut");
    assert.equal(st[sid].status, "line_clear_no_road", "no modeled road access from inside the hazard: reported, not assumed");
    assert.equal(st[sid].alternative, false);
  }
  assert.ok(t.alternatives_to_road.applies && t.alternatives_to_road.unaffected_without_modeled_road_access.length > 0);
  const cy = q("MATCH (t:TransportNode {kind:'rail_station'}) WHERE t.exposed = false AND t.rail_continues = 'yes' RETURN t.name AS name ORDER BY name");
  assert.ok(cy.some((r) => r.name === "Vernazza") && !cy.some((r) => r.name === "Monterosso"));
  assert.ok(count("MATCH (h:Hazard)-[:EXPOSES]->(:TransportNode {id:'node/7472143593'}) RETURN count(h) AS n") === 1);
  assert.ok(count("MATCH (:Hazard)-[:INTERRUPTS]->(r:RailNode) RETURN count(DISTINCT r) AS n") > 0);
  // Assistant: the local answer carries the theoretical-only caveat and the exploratory notice
  const ans = await __agent.demoAnswer("What transport alternatives exist?");
  assert.match(ans.text, /Rail:/); assert.match(ans.text, /not for operational emergency decisions/);
  assert.match(ans.text, /services, timetables, capacity/);
  const route = await __agent.demoAnswer("Explain the current route");
  assert.match(route.text, /No road route to any model exit avoids the modeled hazards/);
  // Landslide: only a road closure, the rail line is untouched and the origin still has road exits
  loadScenario(findScenario("landslide"));
  setOrigin(nearestTo(44.1465, 9.654));
  t = tinfo();
  assert.equal(t.rail.edges_cut_by_modeled_hazards, 0);
  assert.ok(__egress.transportState().nodes.filter((n) => n.mode === "rail").every((n) => n.rail.continues && n.exposed_by.length === 0));
  const alt=__egress.railAlternative(),road=__egress.state.route;
  assert.ok(road.reachable&&alt&&alt.rail_m>0&&alt.theoretical_only,"road and rail options coexist");
  const options=__egress.roadOptions();assert.ok(options.length>=1&&options.length<=3);assert.deepEqual(options[0].ks,road.ks);
  for(const [i,o] of options.entries()){assert.ok(o.reachable);assert.ok(i===0||o.shared_access_m<=150);for(const k of o.ks){assert.equal(__egress.closedEdges[k],0);const [u,v]=graph.edges[k];assert.equal(__egress.blkArray[u],0);assert.equal(__egress.blkArray[v],0);}}
  assert.equal(__egress.scenarioInformation().mobility.road_options.length,options.length);
  assert.equal(alt.stations[0].name,"Monterosso");
  assert.equal(alt.target,"rail_boundary");
  assert.ok(tr.rail.boundary.includes(alt.target_index));
  for(const s of alt.steps){
    if(s.mode==="road"){assert.equal(__egress.closedEdges[s.k],0);assert.equal(__egress.blkArray[s.from],0);assert.equal(__egress.blkArray[s.to],0);}
    if(s.mode==="rail"){assert.equal(__egress.transportState().blockedEdges[s.k],0);assert.equal(tr.rail.edges[s.k][3]&4,0);}
    if(s.mode==="transfer"){const site=tr.nodes.find(n=>n.id===s.station_id);assert.ok(site.access.some(a=>a.i===s.road_i));assert.ok([site.rail.i,...(site.rail.also??[])].includes(s.rail_i));}
  }
  assert.equal(t.rail_alternative.distance_m,alt.distance_m);
  assert.equal(typeof t.rail_alternative.shares_road_segments,"boolean");
  const physicalKey=k=>{const [u,v]=graph.edges[k];return Math.min(u,v)+":"+Math.max(u,v);};
  for(let i=1;i<options.length;i++)for(let j=0;j<i;j++){
    const a=options[i].ks,b=options[j].ks;let n=0,m=0;
    while(n<a.length&&n<b.length&&physicalKey(a[n])===physicalKey(b[n])&&m+Math.max(graph.edges[a[n]][2],graph.edges[b[n]][2])<=150+1e-6){m+=Math.max(graph.edges[a[n]][2],graph.edges[b[n]][2]);n++;}
    const rest=new Set(a.slice(n).map(physicalKey));assert.ok(b.every(k=>!rest.has(physicalKey(k))),"no later shared segment");
    const other=new Set(b.slice(n).map(physicalKey));assert.ok(a.every(k=>!other.has(physicalKey(k))),"no rejoining after local access");
  }
  assert.ok(__egress.dependencyEvidence("rail",alt.steps.find(s=>s.mode==="rail").from).evidence.length>0,"Relate evidence for rail node");
  const mixedAnswer=await __agent.demoAnswer("Explain the current route");
  assert.match(mixedAnswer.text,/Theoretical road–rail option via Monterosso/);
  assert.match(mixedAnswer.text,/service availability unknown/i);
  loadScenario(findScenario("combined-disruption"));setOrigin(nearestTo(44.1465,9.654));
  assert.equal(__egress.railAlternative()?.stations[0].name,"Levanto","exposed Monterosso station not selected");
  loadScenario(legacyFlood);
  assert.equal(__egress.railAlternative(),null,"previous rail route cleared on scenario change");
}
// 5. Territories without a mode say so instead of inventing one.
if (TERRITORY === "villasimius") { assert.equal(tr.rail.edges.length, 0); assert.ok(tinfo().summary_by_mode.rail.mapped === 0); }
if (TERRITORY === "paradise") { assert.ok(tr.rail.edges.length > 0 && tr.nodes.every((n) => n.mode !== "rail")); }
console.log(`[${TERRITORY}] transport integration passed`);
process.exit(0);
