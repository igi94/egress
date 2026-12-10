// T12 (bare engine): the Relate ledger on the vendored WASM engine, no app. Builds a small territorial graph from an
// oracle fixture, runs both analyses, writes the run, materializes membership, runs every named query and checks
// results against the exact engine sets and the independent oracle. Also: cleanup preserves territorial objects.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import init, { RelateDb } from "../web/vendor/relate/relate.js";
import { makeScope, analyzeRestorations, analyzeInteractions, METRIC_KEYS, hash53 } from "../web/resilience.js";
import * as store from "../web/resilience-store.js";
import { fixtures, bigAssets, oracleEngine, oracleAnalysis } from "./resilience_oracle.mjs";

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
async function runLedger(q, fx, metric = "buildings") {
  const scope = makeScope({ territory_id: "fixture", dataset_version: "v1", hazards: fx.actions.map((a) => ({ id: a.id, edges: a.edges, nodes: a.nodes })) });
  const engine = oracleEngine(fx, { nodeId: (i) => 1000 + i }), restoration = await analyzeRestorations(engine, { scope, metric }), interaction = await analyzeInteractions(engine, { scope, metric, cache: restoration.cache });
  const id = "an_" + hash53(scope.scenario_fingerprint + metric);
  const run = { id, scope, metric, restoration, interaction, actions: ledgerActions(fx), currentCounts: restoration.current_loss_counts, createdAt: "2026-12-07T00:00:00Z", seq: ++seq };
  return { scope, restoration, interaction, run, id };
}
const pairOf = (res, ids) => res.candidates?.find((c) => c.action_ids.join() === ids.join()) ?? res.pairs?.find((c) => c.action_ids.join() === ids.join());
let checks = 0, seq = 0;
const eq = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };

// ---- T01/T02/T03: the four required questions on native Relate
{
  const q = newDb(), fx = fixtures.T02(); buildTerritory(q, fx);
  const before = JSON.stringify([q("MATCH (j:Junction) RETURN j.i AS i, j.id AS id, j.blocked AS b ORDER BY i"), q("MATCH ()-[r:ROAD]->() RETURN r.k AS k ORDER BY k"), q("MATCH (a:Asset) RETURN a.id AS id ORDER BY id")]);
  const { restoration, interaction, run, id } = await runLedger(q, fx);
  const res = await store.writeRun(q, run);
  eq(res.written.candidates, 3 + 1, "2 singles + 1 pair restoration, 1 interaction pair");
  // ranking query (Q1)
  const rank = store.runQuery(q, "rank_restoration_pairs", { run: id, metric: "buildings", limit: 10 });
  eq(rank.rows.map((r) => [r.id, r.recovered, r.joint_extra]), [[pairOf(restoration, ["P", "Q"]).candidate_id, 1, 1]]);
  assert.ok(rank.executed && /ORDER BY/.test(rank.cypher) && rank.params.run === id);
  // unmaterialized candidate: explicit status, not zero rows presented as "no sites"
  const cand = pairOf(restoration, ["P", "Q"]);
  eq(q("MATCH (c:AnalysisCandidate {id:$id}) RETURN c.membership_status AS s", { id: cand.candidate_id })[0].s, "not_materialized");
  const unmaterialized=store.runQuery(q, "joint_only_total", { run: id, candidate: cand.candidate_id, metric: "buildings" }); eq(unmaterialized.executed,false,"not materialized is not measured zero"); eq(unmaterialized.status,"not_materialized");
  // Q2 joint-only sites after materialization, verified against native DISTINCT counts
  const mat = await store.materializeCandidate(q, id, cand, restoration.detail.get(cand.candidate_id));
  eq(mat.status, "complete");
  assert.ok(Object.values(mat.verification).every((v) => v.match));
  const sites = store.runQuery(q, "joint_only_assets", { run: id, candidate: cand.candidate_id, metric: "buildings" });
  eq(sites.rows.map((r) => [r.site, r.access_node, r.source]), [["h", 1002, "Synthetic fixture"]], "joint-only site with its original access junction and provenance");
  eq(store.runQuery(q, "joint_only_total", { run: id, candidate: cand.candidate_id, metric: "buildings" }).rows, [{ distinct_members: 1, relationships: 1 }]);
  // interaction candidate: combined-only is 0 for the series graph
  const ic = pairOf(interaction, ["P", "Q"]);
  eq(store.runQuery(q, "rank_interaction_pairs", { run: id, metric: "buildings", limit: 5 }).rows[0].combined_only, 0);
  const mi = await store.materializeCandidate(q, id, ic, interaction.detail.get(ic.candidate_id)); eq(mi.status, "complete");
  // Q3: sites shared by two candidates are exact (single P recovers nothing here; use the pair against itself via the interaction LOSES set below)
  eq(store.runQuery(q, "candidate_metrics", { run: id, candidate: ic.candidate_id }).rows.find((r) => r.metric === "buildings").membership, "complete");
  // Q4 segments blocked by two actions: none in T02
  eq(store.runQuery(q, "still_blocked_segments", { run: id }).rows, []);
  // territorial objects untouched by writes
  eq(JSON.stringify([q("MATCH (j:Junction) RETURN j.i AS i, j.id AS id, j.blocked AS b ORDER BY i"), q("MATCH ()-[r:ROAD]->() RETURN r.k AS k ORDER BY k"), q("MATCH (a:Asset) RETURN a.id AS id ORDER BY id")]), before, "territorial graph unchanged by the ledger");
  // cleanup removes only the run
  store.deleteRun(q, id);
  eq(q("MATCH (n) WHERE n:AnalysisRun OR n:AnalysisCandidate OR n:AnalysisMetric OR n:AnalysisAction OR n:AnalysisSegment RETURN count(n) AS n")[0].n, 0);
  eq(JSON.stringify([q("MATCH (j:Junction) RETURN j.i AS i, j.id AS id, j.blocked AS b ORDER BY i"), q("MATCH ()-[r:ROAD]->() RETURN r.k AS k ORDER BY k"), q("MATCH (a:Asset) RETURN a.id AS id ORDER BY id")]), before, "cleanup preserves the territorial graph");
  eq(q("MATCH ()-[r:ACCESSES]->() RETURN count(r) AS n")[0].n, 1);
}
// ---- T03 duplicate blocker: both actions share the segment; Q4 shows it stays blocked after either is removed
{
  const q = newDb(), fx = fixtures.T03(); buildTerritory(q, fx);
  const { run, id, restoration } = await runLedger(q, fx); await store.writeRun(q, run);
  const rows = store.runQuery(q, "still_blocked_segments", { run: id }).rows;
  eq(rows.map((r) => [r.segment, r.removed, r.still_blocked_by]), [["w0:1001>1000", "P", "Q"], ["w0:1001>1000", "Q", "P"]], "T03: the same stable segment is blocked by both actions");
  eq(restoration.candidates.find((c) => c.action_ids.length === 2).metrics.buildings.recovered_count, 1);
  eq(store.runQuery(q,"remaining_blockers_total",{run:id,removed:["P"]}).rows,[{total:1}]);
  eq(store.runQuery(q,"remaining_blockers_total",{run:id,removed:["P","Q"]}).rows,[{total:0}]);
}
// Candidate filtering happens before pagination; the retained third action alone still blocks the segment.
{
  const q=newDb(), fx=fixtures.T08b();buildTerritory(q,fx);const {run,id}=await runLedger(q,fx);await store.writeRun(q,run);
  eq(store.runQuery(q,"remaining_blockers",{run:id,removed:["P","Q"]}).rows,[{segment:"w1:1001>1000",still_blocked_by:"Z"}]);
  eq(store.runQuery(q,"remaining_blockers_total",{run:id,removed:["P","Q"]}).rows,[{total:1}]);
}
// ---- T01 interaction + restoration on parallel routes; Q3 shared sites between two candidates
{
  const q = newDb(), fx = fixtures.T01(); buildTerritory(q, fx);
  const { run, id, restoration, interaction } = await runLedger(q, fx); await store.writeRun(q, run);
  const p = pairOf(restoration, ["P"]), qq = pairOf(restoration, ["Q"]), pq = pairOf(restoration, ["P", "Q"]), ic = pairOf(interaction, ["P", "Q"]);
  for (const c of [p, qq, pq]) eq((await store.materializeCandidate(q, id, c, restoration.detail.get(c.candidate_id))).status, "complete");
  eq((await store.materializeCandidate(q, id, ic, interaction.detail.get(ic.candidate_id))).status, "complete");
  eq(store.runQuery(q, "shared_sites", { run: id, a: p.candidate_id, b: qq.candidate_id, metric: "buildings" }).rows, [{ common_sites: 1 }], "T01: P and Q each recover h, so they share it");
  const shared = store.runQuery(q, "shared_site_rows", { run: id, a: p.candidate_id, b: qq.candidate_id, metric: "buildings" });
  eq(shared.rows.map((r) => [r.site, r.access_node]), [["h", 1003]]);
  eq(store.runQuery(q, "joint_only_assets", { run: id, candidate: ic.candidate_id, metric: "buildings" }).rows.map((r) => r.site), ["h"], "combined-only site of the interaction candidate");
  const top = store.runQuery(q, "rank_interaction_pairs", { run: id, metric: "buildings", limit: 3 }).rows[0];
  eq([top.combined_only, top.overlap, top.both_increment], [1, 0, 1]);
  // invalid input is rejected, never executed
  assert.ok(store.runQuery(q, "joint_only_assets", { run: id, candidate: "x'; MATCH (n) DETACH DELETE n //", metric: "buildings" }).error);
  assert.ok(store.runQuery(q, "nope", {}).error);
  assert.ok(store.runQuery(q, "rank_restoration_pairs", { run: id, metric: "fuel; DROP", limit: 3 }).error);
}
// ---- T06: 205 affected assets, native DISTINCT 205, duplicate access links do not inflate
{
  const q = newDb(), fx = bigAssets(205); fx.assets[0].access = [3, 3]; buildTerritory(q, fx);
  q("MATCH (a:Asset {id:'b000'}), (j:Junction {i:3}) CREATE (a)-[:ACCESSES {method:'duplicate'}]->(j)");
  const { run, id, restoration, interaction } = await runLedger(q, fx); await store.writeRun(q, run);
  const ic = pairOf(interaction, ["P", "Q"]); const mat = await store.materializeCandidate(q, id, ic, interaction.detail.get(ic.candidate_id));
  eq(mat.status, "complete");
  eq(mat.verification["buildings.JOINT_ONLY"], { engine: 205, native_distinct: 205, relationships: 205, match: true });
  eq(store.runQuery(q, "joint_only_total", { run: id, candidate: ic.candidate_id, metric: "buildings" }).rows, [{ distinct_members: 205, relationships: 205 }]);
  const paged = store.runQuery(q, "joint_only_assets", { run: id, candidate: ic.candidate_id, metric: "buildings", skip: 0, limit: 200 });
  eq(new Set(paged.rows.map((r) => r.site)).size, 200, "display page is a sample (<=200 rows) while the exact distinct count is 205");
  // over-budget candidates are explicit, not silently truncated
  const pq = pairOf(restoration, ["P", "Q"]);
  const small = await store.materializeCandidate(q, id, pq, restoration.detail.get(pq.candidate_id), { budget: 10 });
  eq(small.status, "not_materialized_over_budget");
  eq(q("MATCH (c:AnalysisCandidate {id:$id}) RETURN c.membership_status AS s", { id: pq.candidate_id })[0].s, "not_materialized_over_budget");
}
// ---- eviction keeps the newest three runs; cancel leaves no partial run
{
  const q = newDb(), fx = fixtures.T01(); buildTerritory(q, fx);
  const ids = [];
  for (const metric of ["buildings", "nodes", "zones", "services"]) { const { run, id } = await runLedger(q, fx, metric); ids.push(id); store.evictOldRuns(q, store.LEDGER_MAX_RUNS - 1); await store.writeRun(q, run); }
  eq(store.listRuns(q).map((r) => r.id), ids.slice(1), "oldest run evicted explicitly");
  eq(store.listRuns(q).map((r) => r.id).length, 3);
  const { run } = await runLedger(q, fx, "fuel");
  const cancelled = await store.writeRun(q, run, { isCurrent: () => false });
  eq(cancelled, { cancelled: true });
  eq(store.listRuns(q).some((r) => r.id === run.id), false, "cancelled run leaves nothing behind");
  eq(q("MATCH (m:AnalysisMetric {run_id:$id}) RETURN count(m) AS n", { id: run.id })[0].n, 0);
  // a failure in the middle of the write removes everything the run created and leaves earlier runs intact
  let calls = 0; const flaky = (c, p) => { if (/CREATE \(c\)-\[:HAS_METRIC|UNWIND \$rows AS x CREATE \(:AnalysisMetric/.test(c) && ++calls > 0) throw new Error("injected failure"); return q(c, p); };
  const keep = store.listRuns(q).map((r) => r.id);
  await assert.rejects(store.writeRun(flaky, run), /injected failure/);
  eq(store.listRuns(q).map((r) => r.id), keep, "failed run removed, previous runs kept");
  eq(q("MATCH (n:AnalysisCandidate {run_id:$id}) RETURN count(n) AS n", { id: run.id })[0].n, 0);
}
// ---- compare saved analyses (same dataset)
{
  const q = newDb(), fx = fixtures.T01(); buildTerritory(q, fx);
  const a = await runLedger(q, fx, "buildings"); await store.writeRun(q, a.run);
  const fx2 = fixtures.T01(); fx2.actions.push({ id: "R", edges: [0], nodes: [] });
  const b = await runLedger(q, fx2, "buildings"); await store.writeRun(q, b.run);
  const cmp = store.runQuery(q, "compare_runs", { a: a.id, b: b.id, metric: "buildings" });
  assert.ok(cmp.rows.length >= 3 && cmp.rows.some((r) => r.kind === "restoration_pair"), "candidates are matched by effective footprint");
  assert.notEqual(a.scope.scenario_fingerprint, b.scope.scenario_fingerprint);
}
{
  const q = newDb(), fx = fixtures.T02(); buildTerritory(q, fx);
  const a = await runLedger(q, fx, "buildings"), b = await runLedger(q, fx, "nodes");
  await store.writeRun(q, a.run); await store.writeRun(q, b.run);
  await assert.rejects(store.writeRun(q,a.run),/already exists/);
  const c = pairOf(a.restoration, ["P","Q"]), d = pairOf(b.restoration, ["P","Q"]);
  eq(c.candidate_id, d.candidate_id, "logical candidate shared across runs");
  eq((await store.materializeCandidate(q, a.id, c, a.restoration.detail.get(c.candidate_id))).status, "complete");
  eq((await store.materializeCandidate(q, b.id, d, b.restoration.detail.get(d.candidate_id))).status, "complete");
  for (const run of [a,b]) eq(store.runQuery(q, "joint_only_total", {run:run.id,candidate:c.candidate_id,metric:"buildings"}).rows,[{distinct_members:1,relationships:1}]);
  const remaining = store.runQuery(q,"remaining_blockers_total",{run:a.id,removed:["P","Q"]}); eq(remaining.rows,[{total:0}]);
  store.deleteRun(q,a.id);
  eq(store.runQuery(q, "joint_only_total", {run:b.id,candidate:c.candidate_id,metric:"buildings"}).rows,[{distinct_members:1,relationships:1}]);
}
console.log(`Resilience ledger tests on bare Relate WASM passed (${checks} assertions)`);
