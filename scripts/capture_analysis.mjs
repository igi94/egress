// Run one complete resilience analysis on the real app and the bundled Relate WASM, then record
//  (a) every successful WRITE statement (base graph, scenario state, ledger) so that native Relate can replay it, and
//  (b) the exact results the WASM engine produced (counts, member IDs, named-query rows) for the parity check.
// Run from the repository root; the output is temporary input for scripts/build_analysis_db.py.
// Usage: node scripts/capture_analysis.mjs TERRITORY SCENARIO OUTPUT.json
// No network, no API key. The clock is pinned so the analysis ID and created_at are reproducible.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const [TERRITORY, SCENARIO, OUTPUT] = process.argv.slice(2);
assert.ok(TERRITORY && SCENARIO && OUTPUT, "Usage: node scripts/capture_analysis.mjs TERRITORY SCENARIO OUTPUT.json");

// Pin the clock (analysis IDs and created_at derive from it). Performance timers are untouched.
const PINNED = Date.parse("2026-12-08T00:00:00.000Z");
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a) { super(...(a.length ? a : [PINNED])); }
  static now() { return PINNED; }
};

const { RelateDb } = await import("../web/vendor/relate/relate.js");
const journal = [];
const original = RelateDb.prototype.execute;
const WRITE = /\b(CREATE|MERGE|SET|DELETE|REMOVE)\b/;
let recording = true;
RelateDb.prototype.execute = function (query, params) {
  const wire = original.call(this, query, params);
  if (recording && WRITE.test(query)) {
    const envelope = JSON.parse(wire);
    if (envelope.error) throw Error(envelope.error);
    journal.push({ query, params: params == null ? null : JSON.parse(params) });
  }
  return wire;
};

const { bootApp } = await import("../tests/harness.mjs");
const app = await bootApp(TERRITORY);
const scenario = app.scenarios.find((s) => s.id === SCENARIO);
assert.ok(scenario, "Unknown scenario " + SCENARIO);
app.loadScenario(scenario);
await new Promise((r) => setTimeout(r, 0));

const metric = "buildings";
const res = await app.runResilience({ metric });
assert.equal(res.status, "complete", JSON.stringify(res.error ?? res));
assert.equal(res.ledger.status, "verified");
const run = app.lastResilience();
const all = [...res.candidates, ...res.pairs];
// Materialise EXACT membership for every candidate (the live app materialises the top candidates; the demo database stores all).
for (const c of all) {
  const e = await app.resilienceEvidence({ analysis_id: res.analysis_id, candidate_id: c.candidate_id, metric });
  assert.ok(!e.error && !e.cancelled, "evidence failed for " + c.candidate_id + ": " + JSON.stringify(e));
  assert.equal(e.membership_status, "complete", c.candidate_id + " membership " + e.membership_status);
}
recording = false;

const { RI, ledger } = app, q = app.q, metrics = RI.METRIC_KEYS;
const sorted = (s) => [...s].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const detailOf = (id) => run.restoration.detail.get(id) ?? run.interaction.detail.get(id);

// Exact engine sets per candidate, metric and membership relationship.
const members = {};
for (const c of all) {
  const d = detailOf(c.candidate_id), per = {};
  for (const m of metrics) {
    if (c.metrics[m]?.available === false) continue;
    if (d.kind === "interaction") per[m] = { JOINT_ONLY: sorted(d.sets[m].combined_only), OVERLAPS: sorted(d.sets[m].overlap), LOSES: sorted(d.sets[m].both) };
    else if (d.kind === "pair") per[m] = { RECOVERS: sorted(d.gained[m]), JOINT_ONLY: sorted(d.joint[m]), OVERLAPS: sorted(d.overlap[m]) };
    else per[m] = { RECOVERS: sorted(d.gained[m]) };
  }
  members[c.candidate_id] = per;
}

// Named queries executed on the WASM engine: the native results must equal these rows.
const target = (m) => (m === "nodes" ? "nodes" : m === "zones" ? "zones" : "assets");
const named = [];
const exec = (name, params) => {
  const r = ledger.runQuery(q, name, params);
  assert.ok(!r.error, name + " " + JSON.stringify(params) + " " + r.error);
  assert.notEqual(r.executed, false, name + " not executed: " + r.status);
  // runQuery maps the -1 "not applicable" sentinel to null for display; the parity check compares the raw rows of the same Cypher.
  const raw = q(ledger.QUERIES[name].cypher, r.params);
  assert.equal(raw.length, r.row_count);
  named.push({ name, params: r.params, rows: raw, row_count: raw.length });
};
exec("runs", {});
for (const c of all) {
  exec("candidate_metrics", { run: run.id, candidate: c.candidate_id });
  for (const m of metrics) {
    if (c.metrics[m]?.available === false) continue;
    for (const rel of Object.keys(members[c.candidate_id][m])) {
      const k = rel.toLowerCase();
      const p = { run: run.id, candidate: c.candidate_id, metric: m };
      exec(rel === "JOINT_ONLY" ? "joint_only_total" : "count_" + k, p);
      exec(rel === "JOINT_ONLY" ? "joint_only_" + target(m) : `members_${k}_${target(m)}`, { ...p, skip: 0, limit: 200 });
    }
  }
}
for (const m of metrics) { exec("rank_restoration_pairs", { run: run.id, metric: m, limit: 25 }); exec("rank_interaction_pairs", { run: run.id, metric: m, limit: 25 }); }
for (const a of run.actions) exec("action_segments", { run: run.id, action: `${run.id}|${a.id}`, skip: 0, limit: 200 });
exec("still_blocked_segments", { run: run.id, skip: 0, limit: 200 });
for (const c of res.candidates) { exec("remaining_blockers", { run: run.id, removed: c.action_ids, skip: 0, limit: 200 }); exec("remaining_blockers_total", { run: run.id, removed: c.action_ids }); }

const counts = {
  nodes: q("MATCH (n) RETURN count(n) AS n")[0].n, relationships: q("MATCH ()-[r]->() RETURN count(r) AS n")[0].n,
  ledger: Object.fromEntries(["AnalysisRun", "AnalysisCandidate", "AnalysisMetric", "AnalysisAction", "AnalysisSegment"].map((l) => [l, q(`MATCH (n:${l}) RETURN count(n) AS n`)[0].n])),
  membership_relationships: Object.fromEntries(["RECOVERS", "JOINT_ONLY", "OVERLAPS", "LOSES"].map((r) => [r, q(`MATCH (:AnalysisMetric)-[x:${r}]->() RETURN count(x) AS n`)[0].n])),
};
const queryDefs = Object.fromEntries(Object.entries(ledger.QUERIES).map(([name, d]) => [name, { title: d.title, cypher: d.cypher, params: d.params, note: d.note }]));
await writeFile(OUTPUT, JSON.stringify({
  format: 1, territory: TERRITORY, scenario: SCENARIO, scenario_title: scenario.title, dataset_version: app.territory.datasetVersion, pinned_clock: new RealDate(PINNED).toISOString(),
  analysis_id: run.id, metric, scope: res.scope, coverage: res.coverage, interaction_coverage: res.interaction_coverage, baseline_loss_counts: res.baseline_loss_counts, current_loss_counts: res.current_loss_counts,
  action_labels: res.action_labels,
  candidates: all.map((c) => ({ candidate_id: c.candidate_id, kind: c.kind, action_ids: c.action_ids, metrics: c.metrics })),
  members, named, counts, query_definitions: queryDefs, journal,
}));
console.log(`${TERRITORY} ${SCENARIO}: analysis ${run.id}, ${all.length} candidates, ${journal.length} write statements, ${named.length} named-query results`);
process.exit(0);
