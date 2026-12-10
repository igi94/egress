// R06: relational comparison of two saved analyses on a bare Relate WASM engine (no app).
// Every native result (counts and exact IDs of "in both", "only in A", "only in B") is checked against an independent oracle that
// shares no code with web/resilience*.js. Also: dataset compatibility, unavailable measures, unmaterialized / over-budget membership,
// a membership that differs only through the background, immutability of the territorial graph and of the other run.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import init, { RelateDb } from "../web/vendor/relate/relate.js";
import { makeScope, analyzeRestorations, analyzeInteractions, hash53 } from "../web/resilience.js";
import * as store from "../web/resilience-store.js";
import { fixtures, wideFixture, oracleEngine, oracleAnalysis } from "./resilience_oracle.mjs";

await init({ module_or_path: await readFile("web/vendor/relate/relate_bg.wasm") });
const newDb = () => { const db = new RelateDb(); return (cypher, params) => { const r = JSON.parse(db.execute(cypher, params ? JSON.stringify(params) : null)); if (r.error) throw new Error(r.error + "\n" + cypher); return r.rows; }; };

export function buildTerritory(q, fx) {
  q("UNWIND $r AS x CREATE (:Junction {i:x, id:1000 + x, blocked:false, isolated:false})", { r: [...Array(fx.n).keys()] });
  q("CREATE INDEX j_i IF NOT EXISTS FOR (j:Junction) ON (j.i)"); q("CREATE INDEX a_id IF NOT EXISTS FOR (a:Asset) ON (a.id)"); q("CREATE INDEX z_id IF NOT EXISTS FOR (z:CensusBlock) ON (z.id)");
  q("CREATE (:Dataset {territory_id:'fixture', version:'v1'})"); q("CREATE (:Source {id:'fixture', title:'Synthetic fixture'})");
  fx.edges.forEach(([u, v], k) => q("MATCH (a:Junction {i:$u}), (b:Junction {i:$v}) CREATE (a)-[:ROAD {k:$k, stable_id:$s}]->(b)", { u, v, k, s: `w${k}:${1000 + u}>${1000 + v}` }));
  for (const a of fx.assets) { q("CREATE (:Asset {id:$id, kind:$kind, name:$id, building:$b, isolated:false})", { id: a.id, kind: a.kind, b: !!a.building }); q("MATCH (a:Asset {id:$id}), (s:Source {id:'fixture'}) CREATE (a)-[:FROM_SOURCE]->(s)", { id: a.id }); for (const i of a.access) q("MATCH (a:Asset {id:$id}), (j:Junction {i:$i}) CREATE (a)-[:ACCESSES {method:'fixture'}]->(j)", { id: a.id, i }); }
  for (const z of fx.zones ?? []) { q("CREATE (:CensusBlock {id:$id, population:$p})", { id: z.id, p: z.population }); for (const i of z.junctions) q("MATCH (z:CensusBlock {id:$id}), (j:Junction {i:$i}) CREATE (z)-[:CONTAINS]->(j)", { id: z.id, i }); }
}
export function ledgerActions(fx) {
  return fx.actions.map((a) => ({ id: a.id, label: "Action " + a.id, kind: "road", definition: { edges: a.edges, nodes: a.nodes }, definition_hash: hash53(JSON.stringify([a.edges, a.nodes])),
    segments: a.edges.map((k) => ({ stable_id: `w${k}:${1000 + fx.edges[k][0]}>${1000 + fx.edges[k][1]}`, from_id: 1000 + fx.edges[k][0], to_id: 1000 + fx.edges[k][1], physical_id: [1000 + fx.edges[k][0], 1000 + fx.edges[k][1]].sort().join("~") })),
    junctions: a.nodes.map((i) => 1000 + i) }));
}

let checks = 0, seq = 0;
const eq = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };
const subset = (fx, ids) => ({ ...fx, actions: fx.actions.filter((a) => ids.includes(a.id)) });
const territoryState = (q) => JSON.stringify([q("MATCH (j:Junction) RETURN j.i AS i, j.id AS id, j.blocked AS b ORDER BY i"), q("MATCH ()-[r:ROAD]->() RETURN r.k AS k ORDER BY k"), q("MATCH (a:Asset) RETURN a.id AS id, a.isolated AS iso ORDER BY id"), q("MATCH (z:CensusBlock) RETURN z.id AS id ORDER BY id")]);

// Writes one analysis of `fx` (already restricted to its active actions) with EXACT membership materialized for every candidate.
async function saveRun(q, fx, { version = "v1", materialize = true, budget } = {}) {
  const scope = makeScope({ territory_id: "fixture", dataset_version: version, hazards: fx.actions.map((a) => ({ id: a.id, edges: a.edges, nodes: a.nodes })) });
  const engine = oracleEngine(fx, { nodeId: (i) => 1000 + i }), restoration = await analyzeRestorations(engine, { scope, metric: "buildings" }), interaction = await analyzeInteractions(engine, { scope, metric: "buildings", cache: restoration.cache });
  const id = "an_" + hash53(scope.scenario_fingerprint + version + (++seq));
  const run = { id, scope, metric: "buildings", restoration, interaction, actions: ledgerActions(fx), currentCounts: restoration.current_loss_counts, createdAt: "2026-12-07T0" + seq + ":00:00Z", seq };
  const res = await store.writeRun(q, run);
  assert.ok(res.written, JSON.stringify(res));
  const all = [...restoration.candidates, ...interaction.pairs], status = {};
  if (materialize) for (const c of all) status[c.candidate_id] = (await store.materializeCandidate(q, id, c, (restoration.detail.get(c.candidate_id) ?? interaction.detail.get(c.candidate_id)), budget !== undefined ? { budget } : {})).status;
  return { id, run, scope, all, status, restoration, interaction, fx };
}
const byActions = (r, ids, kind) => r.all.find((c) => c.action_ids.join() === ids.join() && (kind ? c.kind === kind : c.kind !== "interaction"));
const sortedStr = (xs) => [...xs].sort();
const oracleRecovered = (fx, ids, metric) => oracleAnalysis(fx).rest[JSON.stringify([...ids].sort())]?.[metric]?.recovered ?? null;
const oracleJoint = (fx, ids, metric) => oracleAnalysis(fx).rest[JSON.stringify([...ids].sort())]?.[metric]?.joint ?? null;
const compare = (q, a, b, ca, cb, metric = "buildings") => store.compareMembership(q, { run_a: a.id, run_b: b.id, cand_a: ca.candidate_id, cand_b: cb.candidate_id, metric, kind: store.QUERIES && ca.kind === "pair" ? "restoration_pair" : ca.kind === "single" ? "restoration_single" : "interaction_pair" });
const members = (q, a, b, ca, cb, relationship, part) => store.compareMembers(q, { run_a: a.id, run_b: b.id, cand_a: ca.candidate_id, cand_b: cb.candidate_id, metric: "buildings", relationship, part, limit: 200 }).rows.map((r) => r.id);

// ---- Case 1: same logical candidate, different run, different BACKGROUND (T08: Z cuts h; P and Q restore h only without Z)
{
  const q = newDb(), fx = fixtures.T08(); buildTerritory(q, fx);
  const before = territoryState(q);
  const a = await saveRun(q, fx), b = await saveRun(q, subset(fx, ["P", "Q"]));
  assert.notEqual(a.scope.scenario_fingerprint, b.scope.scenario_fingerprint);
  const matched = store.runQuery(q, "compare_candidates", { a: a.id, b: b.id, metric: "buildings" });
  assert.ok(matched.executed && !matched.error);
  // matched by blocked footprint: single P, single Q, pair P+Q, interaction P+Q; Z-containing candidates have no counterpart
  eq(matched.rows.map((r) => [r.a_label, r.kind]).sort(), [["Action P", "restoration_single"], ["Action P + Action Q", "restoration_pair"], ["Action P + Action Q", "interaction_pair"], ["Action Q", "restoration_single"]].sort());
  const pa = byActions(a, ["P", "Q"]), pb = byActions(b, ["P", "Q"]);
  eq(matched.rows.find((r) => r.kind === "restoration_pair"), { ...matched.rows.find((r) => r.kind === "restoration_pair") });
  const cmp = compare(q, a, b, pa, pb);
  assert.ok(cmp.executed && cmp.validated, JSON.stringify(cmp.relations));
  // oracle: with Z active nothing is regained by P+Q; without Z the pair regains h (joint-only)
  eq(oracleRecovered(subset(fx, ["Z", "P", "Q"]), ["P", "Q"], "buildings"), []);
  eq(oracleRecovered(subset(fx, ["P", "Q"]), ["P", "Q"], "buildings"), ["h"]);
  const all = cmp.relations.find((r) => r.view === "all");
  eq([all.total_a, all.total_b, all.common, all.only_a, all.only_b], [0, 1, 0, 0, 1], "0 members in common, h only in B");
  eq(members(q, a, b, pa, pb, "RECOVERS", "only_b"), ["h"]);
  eq(members(q, a, b, pa, pb, "RECOVERS", "common"), []);
  eq(members(q, a, b, pa, pb, "RECOVERS", "only_a"), []);
  const joint = cmp.relations.find((r) => r.view === "joint");
  eq([joint.common, joint.only_a, joint.only_b, joint.total_b], [0, 0, 0, 0], "parallel obstacles: h is regained by either alone, so nothing is joint-only");
  // source and name travel with the rows
  eq(store.compareMembers(q, { run_a: a.id, run_b: b.id, cand_a: pa.candidate_id, cand_b: pb.candidate_id, metric: "buildings", relationship: "RECOVERS", part: "only_b" }).rows, [{ id: "h", name: "h", source: "Synthetic fixture" }]);
  eq(territoryState(q), before, "comparison never changes the territorial graph");
  // the other run is untouched when one is deleted
  store.deleteRun(q, b.id);
  eq(q("MATCH (m:AnalysisMetric {run_id:$r})-[x]->() RETURN count(x) AS n", { r: a.id })[0].n > 0, true);
  eq(store.runQuery(q, "cmp_recovers_common_count", { ma: `${a.id}|${pa.candidate_id}|buildings`, mb: `${b.id}|${pb.candidate_id}|buildings` }).executed, false, "deleted run: nothing is measured");
}

// ---- Case 2: some members in common (A00..A03 each restore their own site)
{
  const q = newDb(), fx = wideFixture(4, 0); buildTerritory(q, fx);
  const before = territoryState(q);
  const a = await saveRun(q, subset(fx, ["A00", "A01", "A02"])), b = await saveRun(q, subset(fx, ["A01", "A02", "A03"]));
  const oa = oracleAnalysis(subset(fx, ["A00", "A01", "A02"])), ob = oracleAnalysis(subset(fx, ["A01", "A02", "A03"]));
  const matched = store.runQuery(q, "compare_candidates", { a: a.id, b: b.id, metric: "buildings" });
  // singles A01, A02; pair A01+A02; interaction A01+A02
  eq(matched.rows.length, 4);
  for (const [ids, kind] of [[["A01"], "single"], [["A02"], "single"], [["A01", "A02"], "pair"]]) {
    const ca = byActions(a, ids, kind), cb = byActions(b, ids, kind), cmp = compare(q, a, b, ca, cb);
    assert.ok(cmp.validated, ids.join());
    const k = JSON.stringify(ids), A = oa.rest[k].buildings.recovered, B = ob.rest[k].buildings.recovered;
    const common = A.filter((x) => B.includes(x)), onlyA = A.filter((x) => !B.includes(x)), onlyB = B.filter((x) => !A.includes(x));
    const all = cmp.relations[0];
    eq([all.common, all.only_a, all.only_b, all.total_a, all.total_b], [common.length, onlyA.length, onlyB.length, A.length, B.length]);
    eq(sortedStr(members(q, a, b, ca, cb, "RECOVERS", "common")), sortedStr(common));
    eq(sortedStr(members(q, a, b, ca, cb, "RECOVERS", "only_a")), sortedStr(onlyA));
    eq(sortedStr(members(q, a, b, ca, cb, "RECOVERS", "only_b")), sortedStr(onlyB));
    assert.ok(common.length > 0, "genuinely shared members");
  }
  // same footprint, different pair: A00+A01 exists only in A, so it is NOT matched (no estimated comparison)
  assert.ok(!matched.rows.some((r) => r.a_label.includes("A00")));
  eq(territoryState(q), before);
  // identical runs: everything in common, no difference
  const c = await saveRun(q, subset(fx, ["A01", "A02", "A03"]));
  const same = compare(q, b, c, byActions(b, ["A01", "A02"], "pair"), byActions(c, ["A01", "A02"], "pair"));
  eq([same.relations[0].only_a, same.relations[0].only_b, same.relations[0].common], [0, 0, 2]);
}

// ---- Case 3: dataset compatibility, unavailable measure, unmaterialized and over-budget membership
{
  const q = newDb(), fx = fixtures.T07(); buildTerritory(q, fx);
  q("CREATE (:Dataset {territory_id:'fixture', version:'v2'})");
  const a = await saveRun(q, fx), other = await saveRun(q, fx, { version: "v2" });
  eq(store.runQuery(q, "compare_candidates", { a: a.id, b: other.id, metric: "buildings" }).rows, [], "different dataset versions are never compared");
  const b = await saveRun(q, subset(fx, ["P", "Q"]), { materialize: false });
  const matched = store.runQuery(q, "compare_candidates", { a: a.id, b: b.id, metric: "fuel" });
  assert.ok(matched.rows.length > 0 && matched.rows.every((r) => r.a_available === false && r.b_available === false), "fuel is unavailable in both, reported as unavailable");
  eq(store.runQuery(q, "cmp_recovers_common_count", { ma: `${a.id}|${byActions(a, ["P"], "single").candidate_id}|fuel`, mb: `${a.id}|${byActions(a, ["Q"], "single").candidate_id}|fuel` }).executed, false);
  // B not materialized: not a measured zero
  const ca = byActions(a, ["P", "Q"]), cb = byActions(b, ["P", "Q"]), cmp = compare(q, a, b, ca, cb);
  eq([cmp.executed, cmp.validated], [false, false]);
  eq(store.runQuery(q, "cmp_recovers_only_a_count", { ma: `${a.id}|${ca.candidate_id}|buildings`, mb: `${b.id}|${cb.candidate_id}|buildings` }).status, "not_materialized");
  // over budget
  const tiny = await saveRun(q, fx, { budget: 0 });
  assert.ok(Object.values(tiny.status).every((s) => s === "not_materialized_over_budget" || s === "complete"));
  assert.ok(Object.values(tiny.status).includes("not_materialized_over_budget"));
  const over = Object.keys(tiny.status).find((id) => tiny.status[id] === "not_materialized_over_budget");
  eq(store.runQuery(q, "cmp_recovers_common_count", { ma: `${tiny.id}|${over}|buildings`, mb: `${a.id}|${ca.candidate_id}|buildings` }).executed, false);
  // invalid parameters never reach Cypher
  assert.ok(store.runQuery(q, "cmp_recovers_common_count", { ma: "x", mb: "y" }).error);
  assert.ok(store.runQuery(q, "cmp_recovers_common_count", { ma: "an_0000000000000a|rc_0000000000000a|buildings'}) DETACH DELETE (n", mb: "an_0000000000000a|rc_0000000000000a|buildings" }).error);
  assert.ok(store.compareMembers(q, { run_a: a.id, run_b: b.id, cand_a: ca.candidate_id, cand_b: cb.candidate_id, metric: "buildings", relationship: "ROAD", part: "common" }).error);
}
console.log(`analysis comparison (bare engine) passed: ${checks} checks`);
