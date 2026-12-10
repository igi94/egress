// R07: shared dependencies between road alternatives and the road legs of a road–rail option.
// Part 1: pure fixtures (shared prefix, shared non-prefix, opposite directions, same road other stretch, parallel carriageways,
//         rail access vs later road leg, no routes). Part 2: the real app and bundled Relate WASM on the three territories: the
//         native re-check must agree with the JavaScript set logic, and independence is never claimed.
import assert from "node:assert/strict";
import { sharedRoadDependencies, verifyRouteDependencies, routeQueries } from "../web/dependencies.js";

let checks = 0;
const eq = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };
// arcs: k -> {u, v, way, len, name}; the physical segment is the unordered junction pair (as in the application)
const arcs = [
  /*0*/ { u: 0, v: 1, way: 10, len: 60, name: "Via A" }, /*1*/ { u: 1, v: 2, way: 10, len: 60, name: "Via A" }, /*2*/ { u: 2, v: 3, way: 11, len: 300, name: "Via B" },
  /*3*/ { u: 1, v: 4, way: 12, len: 300, name: "Via C" }, /*4*/ { u: 4, v: 3, way: 13, len: 300, name: "Via D" }, /*5*/ { u: 2, v: 1, way: 10, len: 60, name: "Via A" },
  /*6*/ { u: 1, v: 5, way: 11, len: 200, name: "Via B" }, /*7*/ { u: 5, v: 3, way: 14, len: 200, name: "Via E" }, /*8*/ { u: 6, v: 7, way: 20, len: 100, name: "Parallel 1" },
  /*9*/ { u: 6, v: 7, way: 21, len: 100, name: "Parallel 2" }, /*10*/ { u: 8, v: 9, way: 22, len: 100, name: "Elsewhere" },
];
const seg = (k) => `${arcs[k].way}:${Math.min(arcs[k].u, arcs[k].v)}~${Math.max(arcs[k].u, arcs[k].v)}`;
const ctx = { segmentOf: seg, lengthOf: (k) => arcs[k].len, wayOf: (k) => arcs[k].way, nameOf: (k) => arcs[k].name, stableOf: (k) => `w${arcs[k].way}:${arcs[k].u}>${arcs[k].v}` };
const dep = (routes, rail) => sharedRoadDependencies({ routes, rail, ...ctx });

// 1. shared initial access (prefix): both routes start with arcs 0,1 (120 m), then diverge
{
  const d = dep([{ id: "road-1", ks: [0, 1, 2] }, { id: "road-2", ks: [0, 1, 3, 4] }]);
  const p = d.pairs[0];
  eq(p.segments.map((s) => [s.a_arc, s.zone, s.direction]), [[0, "initial access", "same"], [1, "initial access", "same"]]);
  eq([p.shared_m, p.initial_access_m, p.later_m], [120, 120, 0]);
  assert.match(d.summary.statement, /Shared modeled road segments are proven for Road 1 and Road 2 \(120 m\)/);
  eq(d.summary.independence_proven, false, "never claims independence");
}
// 2. shared NON-prefix: the routes diverge, meet again at arc 2 and diverge
{
  const d = dep([{ id: "road-1", ks: [0, 1, 2] }, { id: "road-2", ks: [6, 7, 2] }]);
  // road-2 starts at junction 1, so only arc 2 is common (junctions 2-3 ... check arc 2 on both)
  eq(d.pairs[0].segments.map((s) => [s.a_arc, s.zone]), [[2, "later"]]);
  eq(d.pairs[0].later_m, 300, "a segment after the local access is reported as later, not as access");
}
// 3. same physical segment travelled in OPPOSITE directions (arcs 1 and 5)
{
  const d = dep([{ id: "road-1", ks: [1, 2] }, { id: "road-2", ks: [5, 0] }]);
  eq(d.pairs[0].segments.map((s) => [s.a_arc, s.b_arc, s.direction]), [[1, 5, "opposite"]]);
}
// 4. same mapped road (way 10) on DIFFERENT stretches: hypothesis only, never a proven shared segment
{
  const d = dep([{ id: "road-1", ks: [0, 2] }, { id: "road-2", ks: [5, 4] }]);
  eq(d.pairs[0].segments.length, 0, "arc 0 (0-1) and arc 5 (2-1) are different segments");
  eq(d.pairs[0].same_road_other_stretch.map((w) => [w.way_id, w.name]), [[10, "Via A"]]);
  eq(d.hypotheses.length, 1);
  eq(d.summary.proven_pairs, 0);
  assert.match(d.summary.statement, /does not prove independent infrastructure/);
}
// 5. parallel carriageways between the same two junctions are ONE modeled segment (shared); close but different junctions are not inferred
{
  const d = dep([{ id: "road-1", ks: [8, 2] }, { id: "road-2", ks: [9, 4] }]);
  eq(d.pairs[0].segments.length, 0, "different mapped ways between the same junction pair are not proven shared segments");
  const e = dep([{ id: "road-1", ks: [8] }, { id: "road-2", ks: [10] }]);
  eq(e.pairs[0].segments.length + e.pairs[0].same_road_other_stretch.length, 0, "nothing is inferred from proximity");
  assert.ok(e.not_inferred.some((x) => /parallel carriageways/.test(x)));
}
// 6. road–rail: road access before the transfer and a later road leg after it
{
  const rail = { steps: [{ mode: "road", k: 0 }, { mode: "road", k: 1 }, { mode: "transfer" }, { mode: "rail", k: 0 }, { mode: "transfer" }, { mode: "road", k: 2 }] };
  const d = dep([{ id: "road-1", ks: [0, 1, 3] }, { id: "road-2", ks: [6, 7, 2] }], rail);
  eq(d.rail.with[0].access.segments.length, 2, "station access uses the same two modeled segments as Road 1");
  eq(d.rail.with[0].later.segments.length, 0);
  eq(d.rail.with[1].access.segments.length, 0);
  eq(d.rail.with[1].later.segments.map((s) => s.a_arc), [2], "road leg after the rail stretch is shared with Road 2");
  assert.match(d.rail.note, /theoretical continuation/);
  eq(d.summary.proven_rail, 2);
}
// 7. no routes / one route / rail without road legs
eq(dep([]).pairs, []); eq(dep([{ id: "road-1", ks: [0] }]).pairs, []);
eq(dep([{ id: "road-1", ks: [0] }], { steps: [{ mode: "rail" }] }).summary.proven_rail, 0);

// 8. native re-check against a fake reader proves that a MISMATCH is reported, not hidden
{
  const routes = [{ id: "road-1", ks: [0, 1, 2], nodes: [0, 1, 2, 3] }, { id: "road-2", ks: [0, 1, 3, 4], nodes: [0, 1, 4, 3] }], analysis = dep(routes);
  const honest = (cypher, params) => {
    if (cypher === routeQueries.route_segments) return { rows: params.steps.map((s) => ({ n: s.n, k: s.k })) };
    if (cypher === routeQueries.shared_segments) return { rows: params.a.filter((x) => params.bk.includes(x.k)).map((x) => ({ a_k: x.k, b_k: x.k })) };
    return { rows: [] };
  };
  eq(verifyRouteDependencies(honest, analysis, routes, (k) => arcs[k]).verified, true);
  const lying = (cypher, params) => (cypher === routeQueries.shared_segments ? { rows: [] } : honest(cypher, params));
  eq(verifyRouteDependencies(lying, analysis, routes, (k) => arcs[k]).verified, false, "disagreement is reported");
  eq(verifyRouteDependencies(()=>{throw Error("native read failed");},analysis,routes,k=>arcs[k]).verified,false,"native failure cannot appear as verified");
}

// ---------- Part 2: the real application on the real WASM engine ----------
const { bootApp, readTerritory } = await import("./harness.mjs");
const territory = process.env.TERRITORY ?? "monterosso";
const app = await bootApp(territory);
const manifest = await readTerritory(territory, "manifest.json");
let analysed = 0, withShared = 0, nativeOk = 0;
for (const sc of app.scenarios.filter((s) => s.type !== "blank")) {
  app.loadScenario(sc);
  const origins = [sc.origin, manifest.center].filter(Boolean);
  for (const o of origins) {
    app.setOrigin(app.nearestTo(o[0], o[1]));
    const info = app.routeDependencyInfo({ verify: true });
    if (!info) continue;
    analysed++;
    assert.ok(info.native, "verification ran");
    assert.equal(info.native.verified, true, `${territory}/${sc.id}: native disagreement ${JSON.stringify(info.native.checks.filter((c) => !c.ok))}`);
    assert.ok(info.native.queries.length >= info.routes.length * 2 - 1);
    eq(info.summary.independence_proven, false);
    nativeOk++;
    if (info.pairs.some((p) => p.segments.length) || info.rail?.with.some((w) => w.access.segments.length || w.later.segments.length)) withShared++;
    // the compact copy exposed to the assistant carries the same statement and never overstates
    const mobility = app.scenarioInformation().mobility;
    if (mobility.shared_dependencies) { eq(mobility.shared_dependencies.statement, info.summary.statement); eq(mobility.shared_dependencies.independence_proven, false); }
  }
}
console.log(`shared dependencies passed: ${checks} pure checks; ${territory}: ${analysed} route sets verified in Relate (${nativeOk} agree), ${withShared} with proven shared segments`);
process.exit(0);
