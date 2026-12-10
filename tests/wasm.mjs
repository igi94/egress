// Real Relate WASM + the real app.js with a minimal DOM stub, run per territory.
// Usage (repository root): TERRITORY=villasimius node tests/wasm.mjs   (default: paradise)
// Invariants are generic: no hard-coded counts, everything is compared with the dataset files themselves.
import assert from "node:assert/strict";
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
const {q,setOrigin,nearestTo,addHazard,clearHazards,critical,loadScenario,findScenario,agentWhatIf,counterfactual,compareScenarios,evaluateScenario,effectsOf} = __egress;
const evidence = __agent.callTool;
const count = (query) => q(query)[0].n;
const isolated = () => evidence("graph_evidence",{view:"isolation"}).rows[0].newly_isolated_junctions;

// 1. Relate holds exactly what the package describes.
assert.equal(__egress.territory.territoryId, TERRITORY);
assert.equal(count("MATCH (j:Junction) RETURN count(j) AS n"), graph.nodes.length);
assert.equal(count("MATCH ()-[r:ROAD]->() RETURN count(r) AS n"), graph.edges.length);
assert.equal(count("MATCH (e:Exit) RETURN count(e) AS n"), graph.exits.length);
// Every edge read back from Relate matches the package: endpoints, length and time (the JS adjacency is built from the same rows).
const stored = q("MATCH (a:Junction)-[r:ROAD]->(b:Junction) RETURN r.k AS k, a.i AS u, b.i AS v, r.length AS len, r.time AS time");
assert.equal(stored.length, graph.edges.length);
for (const r of stored) { const e = graph.edges[r.k]; assert.ok(e[0] === r.u && e[1] === r.v && Math.abs(e[2] - r.len) < 1e-6 && Math.abs(e[2] / e[3] - r.time) < 1e-6, `edge ${r.k} round-trips through Relate`); }
const nodesBack = q("MATCH (j:Junction) RETURN j.i AS i, j.id AS id, j.lat AS lat, j.lon AS lon");
for (const j of nodesBack) assert.ok(graph.nodes[j.i][0] === j.id && graph.nodes[j.i][1] === j.lat && graph.nodes[j.i][2] === j.lon);
const assetsFile = await read(manifest.files.assets);
assert.equal(count("MATCH (a:Asset) RETURN count(a) AS n"), assetsFile.assets.length);
assert.equal(count("MATCH (:Asset)-[r:ACCESSES]->(:Junction) RETURN count(r) AS n"), assetsFile.assets.reduce((n,a)=>n+a.access.length,0));
const population = await read(manifest.files.population);
assert.equal(count("MATCH (b:CensusBlock) RETURN count(b) AS n"), population.length);
assert.equal(count("MATCH (:CensusBlock)-[r:CONTAINS]->(:Junction) RETURN count(r) AS n"), population.reduce((n,z)=>n+z.junctions.length,0));
for (const view of ["isolation","exits","closures","affected","assets","access","census","provenance","data_status","closure_segments","asset_zones","context_metrics","data_gaps"]) assert.ok(Array.isArray(evidence("graph_evidence",{view}).rows));
assert.equal(evidence("graph_evidence",{view:"constructor"}).error,"Unknown evidence view");

// 2. Scenarios: 3 presets + Blank, blank is empty, presets repeat exactly and show an effect on the network.
assert.equal(scenarios.length, 4);
assert.equal(scenarios.filter(s => s.type === "blank").length, 1);
const blank = scenarios.find(s => s.type === "blank");
loadScenario(findScenario(blank.id));
assert.equal(__egress.state.hazards.length, 0); assert.equal(__egress.state.origin, -1); assert.equal(__egress.state.route, null);
assert.equal(isolated(), 0);
const effects = {};
for (const sc of scenarios.filter(s => s.type !== "blank")) {
  assert.ok(["historically-inspired","hypothetical"].includes(sc.type));
  loadScenario(findScenario(sc.id));
  const first = {isolated: isolated(), hazards: __egress.state.hazards.length, time: __egress.state.route?.time ?? null};
  loadScenario(findScenario(blank.id)); loadScenario(findScenario(sc.id));
  const second = {isolated: isolated(), hazards: __egress.state.hazards.length, time: __egress.state.route?.time ?? null};
  assert.deepEqual(second, first, `${sc.id} is repeatable`);
  assert.ok(first.hazards > 0, `${sc.id} places hazards`);
  assert.ok(__egress.state.origin >= 0, `${sc.id} has an origin on the network`);
  const baselineTime = (() => { clearHazards(); return __egress.state.route?.time; })();
  loadScenario(findScenario(sc.id));
  assert.ok(first.isolated > 0 || first.time !== baselineTime, `${sc.id} changes the network (isolated ${first.isolated}, route ${baselineTime} -> ${first.time})`);
  // A closed edge never appears on a route.
  const closed = __egress.closedEdges;
  for (const k of __egress.state.route?.ks ?? []) assert.equal(closed[k], 0, `${sc.id} route avoids closed edges`);
  effects[sc.id] = first;
}
console.log(`[${TERRITORY}] scenario effects`, JSON.stringify(effects));

// 3. Editing: closures only remove reachability; what-if and ranking do not mutate; clear restores baseline.
loadScenario(findScenario(blank.id));
setOrigin(nearestTo(...manifest.center));
assert.ok(__egress.state.route.reachable);
const start = performance.now();
addHazard("zone",__egress.state.origin,650);
assert.ok(isolated() > 0);
assert.equal(__egress.state.route.reachable,false);
console.log(`[${TERRITORY}] zone update`,Math.round(performance.now()-start),"ms");
const before = structuredClone(__egress.state);
const results = critical();
assert.ok(results.length > 3);
assert.deepEqual(__egress.state,before);
console.log(`[${TERRITORY}] ${results.length} named road stretches tested`);
const road = results.find(r => r.additional_isolated_junctions > 0)?.road;
if (road) { const isoBefore = isolated(); const r = agentWhatIf(road); assert.ok(r.additional_isolated_junctions > 0); assert.equal(isolated(), isoBefore); assert.deepEqual(__egress.state, before); }
clearHazards();
assert.ok(__egress.state.route.reachable);
assert.equal(isolated(), 0);
assert.equal(evidence("graph_evidence",{view:"census"}).rows[0].zones, 0);

// 4. Foundations for dependency analysis: explicit relationships, provenance, counterfactuals that never mutate.
const presets = scenarios.filter(sc => sc.type !== "blank");
const live = () => { const e = effectsOf(__egress.blk ?? null, null); return e; };
for (const sc of presets) {
  loadScenario(findScenario(sc.id));
  const hazards = __egress.state.hazards;
  const exactState = () => ({
    shared: __egress.shareState(), live: structuredClone(__egress.state),
    edges: [...__egress.closedEdges], nodes: [...__egress.blkArray],
    route: q("MATCH (:Route)-[r:STEP]->(j:Junction) RETURN r.n AS n, j.id AS id ORDER BY n"),
    status: evidence("graph_evidence", { view: "isolation" }).rows,
  });
  const fingerprint = exactState();
  const report = await __egress.compareRestorations();
  const structural=hazards.filter(h=>h.kind!=="smoke");
  assert.equal(report.tested, structural.length);
  assert.equal(report.eligible, structural.length);
  const hazard = __egress.dependencyEvidence("hazard", hazards[0].id);
  assert.ok(hazard.paginated_total > 0);
  assert.ok(hazard.links.length <= 12);
  const segment = __egress.dependencyEvidence("segment", hazard.links[0].id);
  assert.ok(segment.links.some((link) => link.kind === "hazard" && link.id === hazards[0].id));
  const junction = __egress.dependencyEvidence("junction", segment.links.find((link) => link.kind === "junction").id);
  assert.ok(junction.entity.id);
  if (hazard.paginated_total > 12) {
    const next = __egress.dependencyEvidence("hazard", hazards[0].id, 1);
    // Links to linked secondary effects are context and repeat on every page; only segments/junctions are paged.
    const paged = (links) => links.filter((link) => link.kind !== "hazard");
    assert.ok(paged(next.links).every((link) => !paged(hazard.links).some((prior) => prior.id === link.id)));
  }
  for (const action of report.results) {
    const tested = (await evidence("compare_restorations", { candidate_id: action.id })).results[0];
    const expected = counterfactual({ reopenHazards: [action.id] });
    assert.equal(tested.counts.nodes, -expected.delta.isolated_junctions || 0);
    assert.equal(tested.sites.total, expected.delta.samples.assets_regained.total);
    assert.equal(tested.sites.truncated, tested.sites.total > 200);
    assert.equal(tested.sites.ids.length, Math.min(200, tested.sites.total));
    const recovered = expected.delta.assets_regained.map((id) => assetsFile.assets.find((asset) => asset.id === id));
    if (!tested.sites.truncated) {
      assert.equal(tested.counts.buildings, recovered.filter((asset) => asset.building).length);
      assert.equal(tested.counts.services, recovered.filter((asset) => asset.kind !== "building" && asset.kind !== "bridge"
        || asset.roles?.some((role) => role !== "building" && role !== "bridge")).length);
    }
    assert.equal(tested.counts.zones, expected.delta.samples.zones_regained.total);
    if (tested.sites.total) {
      assert.ok(tested.witness);
      assert.ok(tested.evidence.some((item) => item.cypher.includes("ACCESSES")));
      assert.equal(tested.dependencies.entity.id, tested.witness_asset);
    }
  }
  assert.deepEqual(exactState(), fingerprint);
  console.log(`[${TERRITORY}] ${sc.id}: ${report.tested} restorations in ${report.elapsed_ms} ms, best ${report.results[0].counts.nodes} road nodes`);
  // every closed segment is attributed to a hazard, with a stable id, and joins two junctions
  const closedRows = q("MATCH (h:Hazard)-[:BLOCKS]->(s:ClosureSegment)-[:FROM]->(a:Junction) MATCH (s)-[:TO]->(b:Junction) RETURN h.id AS h, s.k AS k, s.stable_id AS sid, a.i AS u, b.i AS v");
  const closedCount = __egress.closedEdges.reduce((n, v) => n + v, 0);
  assert.equal(new Set(closedRows.map(r => r.k)).size, closedCount, `${sc.id}: closed edges == union of hazard segments`);
  for (const r of closedRows) { const e = graph.edges[r.k]; assert.ok(e[0] === r.u && e[1] === r.v); assert.match(r.sid, /^w\d+:\d+>\d+$/); assert.equal(r.sid, `w${graph.edgeWayIds[r.k]}:${graph.nodes[e[0]][0]}>${graph.nodes[e[1]][0]}`); }
  assert.ok(q("MATCH (h:Hazard)-[:BLOCKS]->(:ClosureSegment) RETURN count(DISTINCT h) AS n")[0].n >= 1);
  // the live scenario equals its definition evaluated without loading it
  const viaDefinition = evaluateScenario(findScenario(sc.id));
  const viaLive = effectsOf(__egress.blkArray, __egress.closedEdges);
  assert.equal(viaDefinition.isolated_junctions, viaLive.isolated_junctions, `${sc.id}: definition == live`);
  assert.deepEqual([...viaDefinition._lostAll].sort(), [...viaLive._lostAll].sort());
  // counterfactual: nothing is written
  const snapshot = JSON.stringify([structuredClone(__egress.state.hazards), count("MATCH (s:ClosureSegment) RETURN count(s) AS n"), count("MATCH (j:Junction) WHERE j.isolated = true RETURN count(j) AS n"), [...__egress.closedEdges].join("")].map(x => typeof x === "string" ? x.length : x));
  const none = counterfactual({});
  assert.equal(none.delta.isolated_junctions, 0, "empty variant changes nothing");
  const all = counterfactual({ reopenHazards: hazards.map(h => h.id) });
  assert.equal(all.variant_effects.isolated_junctions, 0, `${sc.id}: reopening everything restores the baseline`);
  assert.ok(all.delta.isolated_junctions <= 0 && all.delta.assets_lost_access <= 0);
  if (hazards.length > 1) {
    // reopening one hazard equals the scenario without it, and keeps overlapping closures from the others
    const first = hazards[0];
    const without = counterfactual({ reopenHazards: [first.id] });
    assert.ok(without.variant_effects.isolated_junctions <= none.current.isolated_junctions);
  }
  const seg = closedRows[0];
  const reopenedOne = counterfactual({ reopenSegments: [{ hazard: seg.h, k: seg.k }] });
  assert.ok(reopenedOne.variant_effects.isolated_junctions <= none.current.isolated_junctions);
  assert.equal(JSON.stringify([structuredClone(__egress.state.hazards), count("MATCH (s:ClosureSegment) RETURN count(s) AS n"), count("MATCH (j:Junction) WHERE j.isolated = true RETURN count(j) AS n"), [...__egress.closedEdges].join("")].map(x => typeof x === "string" ? x.length : x)), snapshot, `${sc.id}: counterfactuals do not mutate`);
}
// overlapping closures: a segment closed by two hazards stays closed when one is reopened
loadScenario(findScenario(blank.id));
const here = nearestTo(...manifest.center);
addHazard("zone", here, 500); addHazard("zone", here, 500);
const [h1, h2] = __egress.state.hazards;
const both = counterfactual({});
const reopenOne = counterfactual({ reopenHazards: [h1.id] });
assert.equal(reopenOne.variant_effects.isolated_junctions, both.current.isolated_junctions, "identical overlapping hazard keeps the closure");
assert.equal(counterfactual({ reopenHazards: [h1.id, h2.id] }).variant_effects.isolated_junctions, 0);
clearHazards();
// scenario comparison
const [pa, pb] = presets;
const cmp = compareScenarios(pa.id, pb.id);
assert.equal(cmp.a.isolated_junctions + cmp.delta_b_minus_a.isolated_junctions, cmp.b.isolated_junctions);
assert.equal(compareScenarios("nope", pb.id).error, "Unknown scenario id");
// provenance and containment are queryable
assert.equal(count("MATCH (d:Dataset)-[:USES]->(s:Source) RETURN count(s) AS n"), (await read(manifest.files.sources)).length);
assert.equal(count("MATCH (:Asset)-[:FROM_SOURCE]->(:Source) RETURN count(*) AS n"), assetsFile.assets.length);
assert.equal(count("MATCH (:CensusBlock)-[:FROM_SOURCE]->(:Source) RETURN count(*) AS n"), population.length);
assert.equal(count("MATCH (:CensusBlock)-[:CONTAINS_ASSET]->(:Asset) RETURN count(*) AS n"), assetsFile.assets.filter(a => a.zone).length);
assert.equal(q("MATCH (d:Dataset) RETURN d.version AS v, d.cap_population AS p")[0].v, manifest.datasetVersion);
assert.equal(count("MATCH ()-[r:ROAD]->() WHERE r.stable_id IS NOT NULL RETURN count(r) AS n"), graph.edges.length);
const camp = presets.find(x => x.sourceIds.length);
if (camp) { loadScenario(findScenario(camp.id)); assert.ok(count(`MATCH (:Hazard)-[:FROM_SOURCE]->(:Source {id:'${camp.sourceIds[0]}'}) RETURN count(*) AS n`) >= 1); }
// custom-shape hazards: stored as geometry in Relate, never resizable as a circle, round-tripped, closing exactly the touched segments
const ringScn = presets.find(x => x.hazards.some(h => h.curve));
if (ringScn) {
  loadScenario(findScenario(ringScn.id));
  const hz = q("MATCH (h:Hazard) WHERE h.shape = 'curve' RETURN h.id AS id, h.geom AS geom, h.kind AS kind").filter(h => h.kind !== "smoke"); // smoke is a linked secondary effect, not part of the preset definition
  assert.equal(hz.length, ringScn.hazards.filter(h => h.curve).length);
  assert.equal(JSON.parse(hz[0].geom).anchors.length, ringScn.hazards.find(h => h.curve).curve.anchors.length);
  assert.ok(count("MATCH (:Hazard {shape:'curve'})-[:BLOCKS]->(s:ClosureSegment) RETURN count(s) AS n") > 0);
  assert.ok(count("MATCH (:Hazard {shape:'curve'})-[:AFFECTS]->(j:Junction) RETURN count(j) AS n") > 0);
  clearHazards();
}
// context metrics, layers and explicit data gaps
const contextFile = await read(manifest.files.context);
assert.equal(count("MATCH (:Dataset)-[:HAS_METRIC]->(m:ContextMetric)-[:FROM_SOURCE]->(:Source) RETURN count(m) AS n"), contextFile.metrics.length);
assert.equal(count("MATCH (:Dataset)-[:HAS_LAYER]->(l:ContextLayer) RETURN count(l) AS n"), contextFile.layers.length);
assert.equal(count("MATCH (:Dataset)-[:HAS_GAP]->(g:DataGap) RETURN count(g) AS n"), contextFile.notAcquired.length);
assert.ok(evidence("graph_evidence", { view: "data_gaps" }).rows.length === contextFile.notAcquired.length);
console.log(`[${TERRITORY}] WASM integration passed`);
