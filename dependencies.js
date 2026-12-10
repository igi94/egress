export const SITE_TARGETS = {
  healthcare: ["hospital", "clinic", "pharmacy"],
  food: ["supermarket"],
  fuel: ["fuel"],
};
export const METRICS = {
  nodes: "Road nodes with exit access",
  buildings: "Buildings with exit access",
  services: "Services with exit access",
  responders: "Sites reachable by responders",
  healthcare: "Sites with access to healthcare",
  food: "Sites with access to food",
  fuel: "Sites with access to fuel",
  zones: "Census zones with no remaining isolation",
};
export const hasRole = (asset, roles) => roles.includes(asset.kind) || asset.roles?.some((role) => roles.includes(role));
export const isService = (asset) => asset.kind !== "building" && asset.kind !== "bridge"
  || !!asset.roles?.some((role) => role !== "building" && role !== "bridge");
const hasAccess = (asset, reach) => asset.access.some(({ i }) => reach[i]);

export function lostSiteIds(assets, baseline, current) {
  return new Set(assets.filter((asset) => hasAccess(asset, baseline) && !hasAccess(asset, current)).map(({ id }) => id));
}

export function evidenceReader(query) {
  return (cypher, params) => {
    const start = performance.now();
    const rows = query(cypher, params);
    return { cypher, params, rows, elapsed_ms: Math.round(performance.now() - start) };
  };
}

export const blockerQueries = {
  segments: "MATCH (h:Hazard)-[:BLOCKS]->(s:ClosureSegment) RETURN h.id AS h, s.k AS k",
  junctions: "MATCH (h:Hazard)-[af:AFFECTS]->(j:Junction) WHERE af.core = true RETURN h.id AS h, j.i AS i",
};

// Use the complete eligible sets from JS. Each entity is in exactly one batch;
// DISTINCT removes duplicate access or containment relationships within that batch.
export function aggregateRecovery(read, assetIds, responderIds, zoneIds) {
  const proofs = [];
  function aggregate(ids, cypher) {
    const counts = {};
    for (let i = 0; i < ids.length; i += 200) {
      const result = read(cypher, { ids: ids.slice(i, i + 200) });
      const { params, rows, ...proof } = result;
      proofs.push({ ...proof, params: { ids: params.ids.slice(0, 5), total_ids: params.ids.length, sampled: params.ids.length > 5 }, rows });
      for (const [key, count] of Object.entries(rows[0] ?? {})) counts[key] = (counts[key] ?? 0) + (count ?? 0);
    }
    return counts;
  }
  const sites = aggregate(assetIds, "UNWIND $ids AS id MATCH (a:Asset {id:id})-[:ACCESSES]->(:Junction) WITH DISTINCT a RETURN count(a) AS sites, sum(CASE WHEN a.building THEN 1 ELSE 0 END) AS buildings, sum(CASE WHEN a.service THEN 1 ELSE 0 END) AS services");
  const response = aggregate(responderIds, "UNWIND $ids AS id MATCH (a:Asset {id:id})-[:ACCESSES]->(:Junction) RETURN count(DISTINCT a) AS responders");
  const zones = aggregate(zoneIds, "UNWIND $ids AS id MATCH (z:CensusBlock {id:id})-[:CONTAINS]->(:Junction) RETURN count(DISTINCT z) AS zones");
  return { counts: { sites: 0, buildings: 0, services: 0, responders: 0, zones: 0, ...sites, ...response, ...zones }, proofs };
}

/* ---------- Shared dependencies between shown road routes and the road legs of a road–rail option (R07) ----------
 * PROVEN (modeled): the same mapped way and two junctions (either direction); missing way identity requires the same arc lies on both routes.
 *   Geometry is the territory graph's; this is a fact about the modeled network, not about real bridges or carriageways.
 * HYPOTHESIS (never proven here): the same mapped road (OSM way) is used on different stretches, or two routes run close together.
 * NOT INFERRED: bridges, tunnels, parallel carriageways, capacity, shared hazard exposure beyond what Relate lists, rail service.
 * Pure functions: the routing engine supplies arcs; Relate re-checks them natively (verifyRouteDependencies). */
export const DEPENDENCY_NOT_INFERRED = [
  "bridges, tunnels or other shared structures (the road data does not mark them)",
  "closeness or parallel carriageways: routes that never share a modeled segment are not proven physically independent",
  "road capacity, traffic, or rail service (rail is a theoretical continuation; no timetable is known)",
];
const INITIAL_ACCESS_M = 150;
const routeName = (id) => (id === "rail" ? "Rail" : "Road " + String(id).replace(/\D+/g, ""));
function profile(ks, ctx) {
  const bySegment = new Map(), ways = new Map();
  let m = 0;
  ks.forEach((k, position) => {
    const seg = ctx.segmentOf(k), metres = ctx.lengthOf(k);
    if (!bySegment.has(seg)) bySegment.set(seg, { k, position, start_m: m, metres });
    const way = ctx.wayOf(k); if (way) ways.set(way, (ways.get(way) ?? 0) + metres);
    m += metres;
  });
  return { bySegment, ways };
}
function compareKs(aKs, bKs, ctx, max = INITIAL_ACCESS_M) {
  const a = profile(aKs, ctx), b = profile(bKs, ctx), segments = [];
  for (const [seg, x] of a.bySegment) {
    const y = b.bySegment.get(seg); if (!y) continue;
    const initial = x.start_m + x.metres <= max + 1e-6 && y.start_m + y.metres <= max + 1e-6;
    segments.push({ segment: ctx.stableOf ? ctx.stableOf(x.k) : String(seg), a_arc: x.k, b_arc: y.k, direction: x.k === y.k ? "same" : "opposite", way_id: ctx.wayOf(x.k) || null, name: ctx.nameOf?.(x.k) || null,
      metres: Math.round(x.metres), a_position: x.position + 1, b_position: y.position + 1, zone: initial ? "initial access" : "later" });
  }
  const sharedWays = [];
  for (const [way, am] of a.ways) if (b.ways.has(way) && !segments.some((s) => s.way_id === way)) sharedWays.push({ way_id: way, name: ctx.nameOf?.([...a.bySegment.values()].find((x) => ctx.wayOf(x.k) === way)?.k) || null, a_metres: Math.round(am), b_metres: Math.round(b.ways.get(way)) });
  const sum = (list) => list.reduce((n, s) => n + s.metres, 0);
  return { segments, shared_m: sum(segments), initial_access_m: sum(segments.filter((s) => s.zone === "initial access")), later_m: sum(segments.filter((s) => s.zone === "later")), same_road_other_stretch: sharedWays };
}
/** routes: [{id, ks}] (road alternatives in order); rail: {steps:[{mode,k}]} or null. ctx: {segmentOf, lengthOf, wayOf, nameOf?, stableOf?}. */
export function sharedRoadDependencies({ routes, rail = null, ...ctx }) {
  const pairs = [];
  for (let i = 0; i < routes.length; i++) for (let j = i + 1; j < routes.length; j++) pairs.push({ a: routes[i].id, b: routes[j].id, ...compareKs(routes[i].ks, routes[j].ks, ctx) });
  let railLegs = null;
  if (rail) {
    const steps = rail.steps ?? [], firstTransfer = steps.findIndex((s) => s.mode === "transfer");
    const access = steps.slice(0, firstTransfer < 0 ? steps.length : firstTransfer).filter((s) => s.mode === "road").map((s) => s.k);
    const later = steps.slice(firstTransfer < 0 ? steps.length : firstTransfer).filter((s) => s.mode === "road").map((s) => s.k);
    railLegs = { id: "rail", access_ks: access, later_ks: later, with: routes.map((r) => ({ route: r.id, access: compareKs(access, r.ks, ctx, Infinity), later: compareKs(later, r.ks, ctx, Infinity) })),
      note: "Rail is a theoretical continuation after the station transfer; its road legs before and after the rail stretch are compared with each road route. No service or timetable is known." };
  }
  const provenPairs = pairs.filter((p) => p.segments.length), provenRail = railLegs?.with.filter((w) => w.access.segments.length || w.later.segments.length) ?? [];
  const hypotheses = pairs.filter((p) => p.same_road_other_stretch.length).map((p) => ({ a: p.a, b: p.b, same_road_other_stretch: p.same_road_other_stretch }));
  const statement = provenPairs.length || provenRail.length
    ? "Shared modeled road segments are proven for " + [...provenPairs.map((p) => `${routeName(p.a)} and ${routeName(p.b)} (${p.shared_m} m)`), ...provenRail.map((w) => `the rail option and ${routeName(w.route)} (${w.access.shared_m + w.later.shared_m} m)`)].join("; ") + ". Segments not listed are not proven independent."
    : "No shared modeled road segment between the displayed routes. This does not prove independent infrastructure.";
  return { version: 1, routes: routes.map((r) => r.id), pairs, rail: railLegs, hypotheses, summary: { proven_pairs: provenPairs.length, proven_rail: provenRail.length, hypotheses: hypotheses.length, independence_proven: false, statement }, not_inferred: DEPENDENCY_NOT_INFERRED };
}

// Native re-check in Relate. The routing engine finds the routes; Relate must (1) know every shown arc with the same identity and
// (2) return exactly the shared segments the JavaScript set logic reports, and (3) list the hazards whose influence touches both routes.
export const routeQueries = {
  route_segments: "UNWIND $steps AS x MATCH (p:Junction {i:x.u})-[r:ROAD {k:x.k}]->(q:Junction {i:x.v}) RETURN x.n AS n, r.k AS k, r.stable_id AS segment, r.way_id AS way, r.name AS name, r.length AS metres ORDER BY n",
  shared_segments: "UNWIND $a AS x MATCH (p:Junction {i:x.u})-[ra:ROAD {k:x.k}]->(q:Junction {i:x.v}) MATCH (p)-[rb:ROAD]-(q) WHERE rb.k IN $bk AND (ra.k = rb.k OR (ra.way_id <> 0 AND ra.way_id = rb.way_id)) RETURN DISTINCT ra.k AS a_k, rb.k AS b_k, ra.stable_id AS a_segment, rb.stable_id AS b_segment, ra.way_id AS way, ra.length AS metres ORDER BY a_k, b_k",
  route_hazards: "UNWIND $nodes AS i MATCH (h:Hazard)-[af:AFFECTS]->(j:Junction {i:i}) RETURN h.id AS hazard, h.label AS label, count(DISTINCT j) AS junctions, max(af.w) AS max_weight ORDER BY hazard",
};
const arcsOf = (ks, arc) => ks.map((k, n) => ({ n, k, ...arc(k) }));
/** read(cypher, params) -> {rows}. arc(k) -> {u, v} junction indices. Returns {verified, checks[], queries[]}; never throws on a mismatch. */
export function verifyRouteDependencies(read, analysis, routes, arc) {
  const byId = new Map(routes.map((r) => [r.id, r])), queries = [], checks = [];
  let queryFailed=false;
  const run = (name, params) => { let r;try{r=read(routeQueries[name],params);if(r?.error||!Array.isArray(r?.rows))throw Error(r?.error??"No query rows");}catch(e){queryFailed=true;queries.push({name,cypher:routeQueries[name],row_count:0,error:String(e?.message??e)});return [];} queries.push({ name, cypher: routeQueries[name], params: { ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, Array.isArray(v) ? { items: v.length, first: v.slice(0, 2) } : v])) }, row_count: r.rows.length }); return r.rows; };
  for (const r of routes) {
    const steps = arcsOf(r.ks, arc), rows = run("route_segments", { steps });
    checks.push({ check: "route arcs exist natively", route: r.id, ok: rows.length === steps.length && rows.every((x, i) => x.k === steps[i].k) });
  }
  for (const p of analysis.pairs) {
    const a = byId.get(p.a), b = byId.get(p.b), rows = run("shared_segments", { a: arcsOf(a.ks, arc), bk: b.ks });
    const expected = new Set(p.segments.map((s) => s.a_arc)), got = new Set(rows.map((x) => x.a_k));
    const exp = p.segments.map((s) => s.a_arc).sort((x, y) => x - y).join(), nat = [...got].sort((x, y) => x - y).join();
    checks.push({ check: "shared segments equal", pair: [p.a, p.b], ok: exp === nat && p.segments.every(s=>rows.some(r=>r.a_k===s.a_arc&&r.b_k===s.b_arc)), js: expected.size, native: got.size });
  }
  for(const [leg,ks] of [["access",analysis.rail?.access_ks??[]],["later",analysis.rail?.later_ks??[]]])if(ks.length){const steps=arcsOf(ks,arc),rows=run("route_segments",{steps});checks.push({check:"rail road leg arcs exist natively",leg,ok:rows.length===steps.length&&rows.every((x,i)=>x.k===steps[i].k)});}
  for (const w of analysis.rail?.with ?? []) for (const [leg, ks] of [["access", analysis.rail.access_ks], ["later", analysis.rail.later_ks]]) {
    if (!ks.length) continue;
    const rows = run("shared_segments", { a: arcsOf(ks, arc), bk: byId.get(w.route).ks });
    const exp = w[leg].segments.map((x) => x.a_arc).sort((x, y) => x - y).join(), nat = [...new Set(rows.map((x) => x.a_k))].sort((x, y) => x - y).join();
    checks.push({ check: "rail road leg shared segments equal", route: w.route, leg, ok: exp === nat && w[leg].segments.every(s=>rows.some(r=>r.a_k===s.a_arc&&r.b_k===s.b_arc)), js: w[leg].segments.length, native: rows.length });
  }
  const exposure = new Map();
  for (const r of routes) exposure.set(r.id, new Map(run("route_hazards", { nodes: r.nodes ?? [] }).map((x) => [x.hazard, x])));
  const shared_hazards = [];
  for (let i = 0; i < routes.length; i++) for (let j = i + 1; j < routes.length; j++) for (const [h, x] of exposure.get(routes[i].id)) { const y = exposure.get(routes[j].id).get(h); if (y) shared_hazards.push({ a: routes[i].id, b: routes[j].id, hazard: h, label: x.label, a_junctions: x.junctions, b_junctions: y.junctions }); }
  return { verified: !queryFailed && checks.length>0 && checks.every((c) => c.ok), checks, queries, shared_hazards, hazard_note: "Hazard exposure is read from AFFECTS relationships (a junction inside a hazard's modeled influence); it is exposure, not closure, and not damage." };
}
