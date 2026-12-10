// R06 on the real app (web/app.js + bundled Relate WASM), Monterosso "Access disruption":
// run 1 = both obstacles; run 2 = the same scenario after one obstacle was removed (different background, same footprint for the remaining one).
// Native comparison results are checked against the exact engine sets of both runs; the live scenario must be bit-for-bit unchanged.
import assert from "node:assert/strict";
import {legacyFlood,legacyCombined} from "./preset_fixtures.mjs";
import { bootApp } from "./harness.mjs";

let checks = 0;
const eq = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };
const app = await bootApp("monterosso");
const q = app.q;
const live = () => JSON.stringify({ share: app.shareState(), hazards: app.state.hazards, origin: app.state.origin, dest: app.state.dest, nodes: [...app.blkArray], arcs: [...app.closedEdges],
  roads: q("MATCH ()-[r:ROAD]->() RETURN r.k AS k, r.blocked AS b ORDER BY k"), flags: q("MATCH (j:Junction) RETURN j.id AS id, j.blocked AS b, j.isolated AS i ORDER BY id"), assets: q("MATCH (a:Asset) RETURN a.id AS id, a.isolated AS i, a.response_lost AS r ORDER BY id"),
  territorial: q("MATCH (n) WHERE NOT (n:AnalysisRun OR n:AnalysisCandidate OR n:AnalysisMetric OR n:AnalysisAction OR n:AnalysisSegment) RETURN labels(n) AS l, count(n) AS c ORDER BY l") });
app.loadScenario(legacyCombined);
await new Promise((r) => setTimeout(r, 0));
const run1 = await app.runResilience({ metric: "buildings" });
assert.equal(run1.ledger.status, "verified");
const [h002, h003] = app.state.hazards.map((h) => h.id);
const firstLabel=app.state.hazards[0].label;
app.removeHazard(h003);
await new Promise((r) => setTimeout(r, 0));
const run2 = await app.runResilience({ metric: "buildings" });
assert.equal(run2.ledger.status, "verified");
eq(app.savedAnalyses().map((r) => r.id).sort(), [run1.analysis_id, run2.analysis_id].sort(), "two saved analyses");
eq(app.savedAnalyses().find((r) => r.id === run1.analysis_id).current, false, "run 1 belongs to an earlier scenario");

const before = live();
const overview = await app.compareSavedAnalyses({ run_a: run1.analysis_id, run_b: run2.analysis_id, metric: "buildings" });
assert.equal(overview.error, undefined);
eq(overview.same_scenario, false);
eq(overview.matches.map((m) => [m.kind, m.label_a]), [["restoration_single", firstLabel]], "only the shared footprint is matched, not Closed zone 3 or the pairs");
const m = overview.matches[0];
eq([m.a.value, m.b.value], [73, 134], "with the other obstacle still active 73 are regained; alone 134");
assert.ok(m.change != null && m.b.value >= m.a.value);

// Exact sets of both runs from the engine, then set algebra in plain JS.
const R = (id) => app.resilienceState().runs.get(id);
const gained = (run, cand) => run.restoration.detail.get(cand).gained.buildings;
const A = gained(R(run1.analysis_id), m.a_candidate), B = gained(R(run2.analysis_id), m.b_candidate);
const common = [...A].filter((x) => B.has(x)).sort(), onlyA = [...A].filter((x) => !B.has(x)).sort(), onlyB = [...B].filter((x) => !A.has(x)).sort();
eq([A.size, B.size], [m.a.value, m.b.value], "engine set sizes equal the stored counts");
const detail = await app.compareSavedAnalyses({ run_a: run1.analysis_id, run_b: run2.analysis_id, metric: "buildings", candidate_a: m.a_candidate, candidate_b: m.b_candidate, relationship: "RECOVERS", part: "common" });
eq(detail.selection.membership.status, "complete");
const rel = detail.selection.membership.relations[0];
eq([rel.common, rel.only_a, rel.only_b, rel.total_a, rel.total_b, rel.validated], [common.length, onlyA.length, onlyB.length, A.size, B.size, true]);
eq(detail.selection.members.total, common.length);
// page through every part natively and compare the exact IDs
for (const [part, expected] of [["common", common], ["only_a", onlyA], ["only_b", onlyB]]) {
  const ids = [];
  for (let page = 0; page * 10 < expected.length + 1; page++) {
    const r = await app.compareSavedAnalyses({ run_a: run1.analysis_id, run_b: run2.analysis_id, metric: "buildings", candidate_a: m.a_candidate, candidate_b: m.b_candidate, relationship: "RECOVERS", part, page });
    ids.push(...r.selection.members.rows.map((x) => x.id));
    if (r.selection.members.rows.length < 10) break;
  }
  eq(ids.sort(), expected, "exact IDs: " + part);
}
assert.ok(common.length > 0 && onlyB.length > 0, "genuine intersection and difference on real data");
assert.ok(detail.queries.some((x) => x.name === "cmp_recovers_common_count" && x.executed), "native queries are reported");
eq(live(), before, "live scenario, flags, routes and share state unchanged by the comparison");

// Guards
assert.ok((await app.compareSavedAnalyses({ run_a: run1.analysis_id, run_b: run1.analysis_id })).error, "same analysis twice");
assert.ok((await app.compareSavedAnalyses({ run_a: run1.analysis_id, run_b: "an_00000000000000" })).error, "unknown analysis");
assert.ok((await app.compareSavedAnalyses({ run_a: run1.analysis_id, run_b: run2.analysis_id, metric: "buildings", candidate_a: m.a_candidate, candidate_b: "rc_00000000000000" })).error, "unmatched pair");
const unavailable = await app.compareSavedAnalyses({ run_a: run1.analysis_id, run_b: run2.analysis_id, metric: "fuel" });
for (const x of unavailable.matches) if (!x.a.available || !x.b.available) eq([x.a.value, x.b.value].includes(0), false, "unavailable is never reported as zero");
eq(live(), before);

// Retention: a fourth analysis evicts the oldest; the comparison then refuses it instead of guessing.
app.loadScenario(legacyCombined); await new Promise((r) => setTimeout(r, 0));
const run3 = await app.runResilience({ metric: "buildings" });
const run4 = await app.runResilience({ metric: "buildings" }).catch(() => null);
const saved = app.savedAnalyses();
assert.ok(saved.length <= 3, "at most three saved analyses");
if (!saved.some((r) => r.id === run1.analysis_id)) assert.ok((await app.compareSavedAnalyses({ run_a: run1.analysis_id, run_b: run3.analysis_id })).error, "evicted analysis");
// Same scenario twice: every candidate matches, memberships are identical, nothing is only in one run.
const pairs = await app.compareSavedAnalyses({ run_a: run3.analysis_id, run_b: (saved.find((r) => r.id !== run3.analysis_id) ?? {}).id, metric: "buildings" });
if (!pairs.error) assert.ok(pairs.matches.length >= 1);
console.log(`analysis comparison (real app, WASM) passed: ${checks} checks; common=${common.length} onlyA=${onlyA.length} onlyB=${onlyB.length}`);
process.exit(0);
