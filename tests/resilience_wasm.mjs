// Production reachability (web/app.js on the real bundled Relate WASM) against the independent oracle, plus
// T11 (immutability, stale scope, cancel) and T12 (native ledger on the live app). One process, many fixture reboots.
// Usage: node tests/resilience_wasm.mjs [--seeds=150]
import assert from "node:assert/strict";
import { bootApp, readTerritory, fixturePackage } from "./harness.mjs";
import { fixtures, bigAssets, wideFixture, randomFixture, oracleAnalysis, METRICS } from "./resilience_oracle.mjs";

const SEEDS = Number((process.argv.find((a) => a.startsWith("--seeds=")) ?? "--seeds=150").split("=")[1]);
const manifest = await readTerritory("paradise", "manifest.json");
let checks = 0, versions = 0;
const eq = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };
const normalize = (fx) => ({ ...fx, actions: fx.actions.filter((a) => a.edges.length || a.nodes.length) });
const key = (ids) => JSON.stringify([...ids].sort());

async function boot(fx, label) {
  const app = await bootApp("paradise", fixturePackage(fx, "paradise", manifest, "fx-" + label + "-" + ++versions));
  const ids = [];
  for (const a of fx.actions) { if (a.nodes.length) app.addHazard("junction", a.nodes[0], 0, undefined, a.id); else app.addHazard("road", 0, 0, a.edges, a.id); }
  app.state.hazards.forEach((h, i) => { ids[i] = h.id; });
  return { app, toFx: (appId) => fx.actions[ids.indexOf(appId)].id, ids };
}
const capture = (app) => {
  const q = app.q;
  return JSON.stringify({ share: app.shareState(), live: app.state.hazards, origin: app.state.origin, dest: app.state.dest, nodes: [...app.blkArray], arcs: [...app.closedEdges],
    dbEdges: q("MATCH ()-[r:ROAD]->() RETURN r.k AS k, r.blocked AS closed ORDER BY k"),
    blockers: q("MATCH (h:Hazard)-[:BLOCKS]->(s:ClosureSegment) RETURN h.id AS id, s.k AS k ORDER BY id, k"), affects: q("MATCH (h:Hazard)-[a:AFFECTS]->(j:Junction) RETURN h.id AS h, j.i AS i, a.core AS core ORDER BY h, i"),
    flags: q("MATCH (j:Junction) RETURN j.id AS id, j.blocked AS blocked, j.isolated AS isolated ORDER BY id"), assets: q("MATCH (a:Asset) RETURN a.id AS id, a.isolated AS isolated, a.response_lost AS response ORDER BY id"),
    territorial: q("MATCH (n) WHERE NOT (n:AnalysisRun OR n:AnalysisCandidate OR n:AnalysisMetric OR n:AnalysisAction OR n:AnalysisSegment) RETURN labels(n) AS l, count(n) AS c ORDER BY l") });
};
const ledgerCount = (app) => app.q("MATCH (n) WHERE n:AnalysisRun OR n:AnalysisCandidate OR n:AnalysisMetric OR n:AnalysisAction OR n:AnalysisSegment RETURN count(n) AS n")[0].n;

// Compare the production result with the oracle: counts AND IDs for every candidate and every metric.
async function compare(name, fxRaw, { materializeAll = false } = {}) {
  const fx = normalize(fxRaw), { app, toFx } = await boot(fx, name), exp = oracleAnalysis(fx);
  const before = capture(app);
  const res = await app.runResilience({ metric: "buildings" });
  if (!fx.actions.length) { eq(res.status, "empty"); return; }
  assert.equal(res.status, "complete", name + " " + JSON.stringify(res.error ?? res));
  assert.equal(res.ledger.status, "verified", name + " ledger " + JSON.stringify(res.ledger));
  const run = app.lastResilience(), nodeIdx = (id) => id - 100;
  const mapIds = (m, set) => m === "nodes" ? [...set].map(nodeIdx).sort((a, b) => a - b) : [...set].sort();
  eq(res.candidates.length, fx.actions.length + fx.actions.length * (fx.actions.length - 1) / 2, name + " candidate universe");
  for (const c of res.candidates) {
    const fxIds = c.action_ids.map(toFx), e = exp.rest[key(fxIds)], d = run.restoration.detail.get(c.candidate_id);
    for (const m of METRICS) {
      if (e[m] === null) { eq([c.metrics[m].available, c.metrics[m].recovered_count], [false, null], `${name} ${fxIds} ${m} unavailable`); continue; }
      eq(mapIds(m, d.gained[m]), e[m].recovered, `${name} ${fxIds} ${m} recovered IDs`);
      eq(c.metrics[m].remaining_loss_count, e[m].remaining, `${name} ${fxIds} ${m} remaining`);
      if (c.kind === "pair") { eq(mapIds(m, d.joint[m]), e[m].joint, `${name} ${fxIds} ${m} joint IDs`); eq(mapIds(m, d.overlap[m]), e[m].overlap, `${name} ${fxIds} ${m} overlap IDs`); }
    }
  }
  for (const p of res.pairs) {
    const fxIds = p.action_ids.map(toFx), e = exp.inter[key(fxIds)], d = run.interaction.detail.get(p.candidate_id);
    for (const m of METRICS) {
      if (e[m] === null) { eq(p.metrics[m].available, false); continue; }
      eq(mapIds(m, d.sets[m].combined_only), e[m].combined, `${name} ${fxIds} ${m} combined-only IDs`);
      const swap = fxIds[0] > fxIds[1]; // the oracle orders A,B by fixture id; the app by hazard id
      eq([p.metrics[m].background_loss, p.metrics[m].a_increment, p.metrics[m].b_increment, p.metrics[m].both_increment, p.metrics[m].combined_only, p.metrics[m].overlap],
        [e[m].background, swap ? e[m].b : e[m].a, swap ? e[m].a : e[m].b, e[m].both, e[m].combined.length, e[m].overlap.length], `${name} ${fxIds} ${m} interaction counts`);
    }
  }
  // Native parity: materialize every candidate (small fixtures) and compare native DISTINCT counts with the exact engine sets.
  if (materializeAll) for (const c of [...res.candidates, ...res.pairs]) for (const m of ["buildings", "nodes", "zones"]) {
    if (c.metrics[m].available === false) continue;
    const ev = await app.resilienceEvidence({ analysis_id: res.analysis_id, candidate_id: c.candidate_id, metric: m });
    assert.ok(ev.membership_status === "complete", name + " materialize " + JSON.stringify(ev.membership_status));
    for (const qr of ev.queries.filter((x) => /^count_|joint_only_total/.test(x.query))) {
      const engineCount = ev.view === "joint" ? (c.kind === "interaction" ? c.metrics[m].combined_only : c.metrics[m].joint_extra) : (c.kind === "interaction" ? c.metrics[m].both_increment : c.metrics[m].recovered_count);
      eq(qr.rows[0].distinct_members, engineCount, `${name} native DISTINCT equals engine (${m})`); eq(qr.rows[0].relationships, engineCount, "no duplicate relationships");
    }
  }
  eq(capture(app).replace(/"territorial":.*$/, ""), before.replace(/"territorial":.*$/, ""), name + " T11: scenario state byte-equivalent after analysis (ledger labels excluded)");
  return { app, res, run, toFx };
}

// ---- T01..T09, T06 (205 assets), T10 via oracle comparison on the real engine
for (const name of ["T01", "T02", "T03", "T04", "T05", "T07", "T08", "T08b", "T09"]) await compare(name, fixtures[name](), { materializeAll: true });
{
  const { app, res, run } = await compare("T06", bigAssets(205), { materializeAll: true });
  const pq = res.pairs[0], d = run.interaction.detail.get(pq.candidate_id);
  eq([d.sets.buildings.combined_only.size, pq.metrics.buildings.combined_only], [205, 205], "T06 exact 205 (not the 200-item display cap)");
  const ev = await app.resilienceEvidence({ analysis_id: res.analysis_id, candidate_id: pq.candidate_id, metric: "buildings" });
  eq([ev.member_total, ev.members.rows.length, ev.members.truncated], [205, 10, true], "paged evidence, exact total");
  const cf = app.counterfactual({ reopenHazards: [] });
  eq(cf.current.assets_lost_access.ids.length, 200); eq(cf.current.assets_lost_access.total, 205);
}
{
  const fx = wideFixture(10, 4), { app, toFx } = await boot(fx, "T10-14"), res = await app.runResilience({ metric: "buildings" });
  eq([res.coverage.eligible_actions, res.coverage.tested_singles, res.coverage.tested_pairs, res.coverage.eligible_pairs, res.coverage.exhaustive], [14, 14, 66, 91, false], "T10 shortlist counts on the real engine");
  eq(res.interaction_coverage.pair_action_ids, res.coverage.pair_action_ids, "same declared shortlist for both analyses");
  assert.ok(res.warnings.some((w) => /not exhaustive/.test(w)));
  eq(res.coverage.pair_action_ids.filter((id) => toFx(id).startsWith("D")).length, 4, "zero-recovery singles kept");
  // spot-check against the oracle without enumerating all 2^14 subsets: every tested pair, buildings only
  const { oracleLoss } = await import("./resilience_oracle.mjs"), all = fx.actions.map((a) => a.id);
  const full = oracleLoss(fx, all).buildings;
  for (const c of res.candidates.filter((c) => c.kind === "pair").slice(0, 25)) {
    const removed = c.action_ids.map(toFx), L = oracleLoss(fx, all.filter((id) => !removed.includes(id))).buildings;
    eq(c.metrics.buildings.recovered_count, full.filter((x) => !L.includes(x)).length, "pair recovery equals oracle");
  }
}

// ---- T11 state equality, stale scope, cancellation, ordinary behaviour
{
  const fx = fixtures.T01(), { app } = await boot(fx, "T11");
  app.setOrigin(3); const before = capture(app);
  const first = await app.runResilience({ metric: "buildings" });
  for (const c of first.candidates) for (const m of ["buildings", "nodes", "healthcare"]) { const e = await app.resilienceEvidence({ analysis_id: first.analysis_id, candidate_id: c.candidate_id, metric: m }); assert.ok(e.available === false || e.membership_status); }
  for (const c of [...first.candidates, ...first.pairs]) { assert.equal(app.previewResilience({ analysis_id: first.analysis_id, candidate_id: c.candidate_id, metric: "buildings" }), true); app.clearAnalysisPreview(); }
  eq(capture(app).replace(/"territorial":.*$/, ""), before.replace(/"territorial":.*$/, ""), "T11 state after analysis, evidence and previews");
  // preview refuses forged / foreign identifiers
  for (const bad of [{ analysis_id: "an_000000000000ff", candidate_id: first.candidates[0].candidate_id, metric: "buildings" }, { analysis_id: first.analysis_id, candidate_id: "rc_000000000000ff", metric: "buildings" }, { analysis_id: first.analysis_id, candidate_id: first.candidates[0].candidate_id, metric: "nope" }])
    eq(app.previewResilience(bad), false, "forged identifiers are rejected");
  eq((await app.resilienceEvidence({ analysis_id: first.analysis_id, candidate_id: "rc_nothex", metric: "buildings" })).error, "Unknown candidate for this analysis.");
  // cancellation through AbortSignal: no partial verified run, previous run intact
  const ac = new AbortController(), pending = app.runResilience({ metric: "nodes", signal: ac.signal }); ac.abort();
  eq(await pending, { cancelled: true });
  eq(app.q("MATCH (r:AnalysisRun) RETURN r.status AS s, r.id AS id ORDER BY id").map((r) => r.s), ["verified"], "only the earlier verified run exists");
  // a scenario change during the job discards it; no partial run, old identifiers become stale
  const racing = app.runResilience({ metric: "buildings" }); app.addHazard("road", 0, 0, [0], "Late");
  eq(await racing, { cancelled: true });
  eq(app.q("MATCH (r:AnalysisRun {status:'building'}) RETURN count(r) AS n")[0].n, 0, "no half-written run");
  eq((await app.resilienceEvidence({ analysis_id: first.analysis_id, candidate_id: first.candidates[0].candidate_id, metric: "buildings" })).error, "This analysis refers to an earlier scenario. Run it again.", "stale evidence refused");
  eq(app.previewResilience({ analysis_id: first.analysis_id, candidate_id: first.candidates[0].candidate_id, metric: "buildings" }), false, "stale preview refused");
  // clearing the scenario: empty state, no zero result
  app.clearHazards(); eq((await app.runResilience({})).status, "empty");
  // blockers cross-check: tamper with Relate so it disagrees with the live arrays
  app.addHazard("road", 0, 0, [0], "A"); app.addHazard("road", 0, 0, [1], "B");
  app.q("MATCH (s:ClosureSegment {k:0}) DETACH DELETE s");
  const mismatch = await app.runResilience({}); eq(mismatch.error, "blocker_mismatch", "mismatch is reported, never silently ignored"); eq(mismatch.check.closed_not_in_relate, 1);
}
// ---- T12 on the live app: ranking, joint-only members with access/provenance, shared sites, still-blocked, cleanup
{
  const fx = fixtures.T01(), { app } = await boot(fx, "T12");
  const res = await app.runResilience({ metric: "buildings" });
  const st = app.resilienceState();
  const run = app.lastResilience();
  const ranking = app.ledger.runQuery(app.q, "rank_restoration_pairs", { run: res.analysis_id, metric: "buildings", limit: 5 });
  eq(ranking.rows.length, 1); eq(ranking.rows[0].recovered, 1);
  const ic = res.pairs[0];
  eq(app.ledger.runQuery(app.q, "rank_interaction_pairs", { run: res.analysis_id, metric: "buildings", limit: 5 }).rows[0].combined_only, 1);
  const ev = await app.resilienceEvidence({ analysis_id: res.analysis_id, candidate_id: ic.candidate_id, metric: "buildings" });
  eq(ev.members.rows.map((r) => r.id), ["h"]); eq(ev.view, "joint");
  eq(ev.queries.find((x) => x.query === "joint_only_assets").rows.map((r) => [r.site, r.access_node, r.source]), [["h", 103, "Synthetic fixture"]], "joint-only site with original access junction and provenance on the live graph");
  assert.ok(ev.queries.every((x) => x.executed && x.cypher && x.params && Number.isFinite(x.elapsed_ms)));
  eq(ev.witness.available, true); eq(ev.witness.verified_on_original_arcs, true);
  // unmaterialized candidates report their status explicitly
  const p = res.candidates.find((c) => c.action_ids.length === 1);
  const st2 = app.q("MATCH (c:AnalysisCandidate {id:$id}) RETURN c.membership_status AS s", { id: p.candidate_id })[0].s; assert.ok(["not_materialized", "complete"].includes(st2));
  // cleanup: removing the run leaves the territorial graph intact
  const before = capture(app).replace(/"territorial":.*$/, "");
  app.ledger.deleteRun(app.q, res.analysis_id); eq(ledgerCount(app), 0);
  eq(capture(app).replace(/"territorial":.*$/, ""), before, "cleanup preserves territorial graph");
}
// T03 on the live app: duplicate blocker evidence shows still-blocked
{
  const { app, res } = await compare("T03b", fixtures.T03());
  const sb = app.ledger.runQuery(app.q, "still_blocked_segments", { run: res.analysis_id, skip: 0, limit: 10 });
  const hz = app.state.hazards.map((h) => h.id).sort();
  eq(sb.rows.map((r) => [r.removed, r.still_blocked_by]).sort(), [[hz[0], hz[1]], [hz[1], hz[0]]], "both actions block the same stable segment: still blocked after either is removed");
  eq(sb.rows.length, 2);
}
// Independent review: multiple scopes, aborted replacement, restricted and single-only runs.
{
  const { app, ids } = await boot(fixtures.T01(), "Review-scope");
  const a = await app.runResilience({metric:"buildings",actionIds:[ids[0]],singlesOnly:true});
  eq(a.candidates.length,1); eq(a.pairs.length,0); eq(a.candidates[0].action_ids,[ids[0]]);
  const b = await app.runResilience({metric:"buildings"});
  assert.notEqual(a.analysis_id,b.analysis_id); eq(b.coverage.tested_pairs,1);
  const same = b.candidates.find(c=>c.candidate_id===a.candidates[0].candidate_id);
  assert.ok(same);
  const ae = await app.resilienceEvidence({analysis_id:a.analysis_id,candidate_id:same.candidate_id,metric:"buildings"});
  const be = await app.resilienceEvidence({analysis_id:b.analysis_id,candidate_id:same.candidate_id,metric:"buildings"});
  eq(ae.members.rows,be.members.rows);
  const stop = new AbortController(); stop.abort();
  eq(await app.runResilience({signal:stop.signal}),{cancelled:true});
  const old = app.runResilience({metric:"nodes"}), latest = app.runResilience({metric:"buildings"});
  eq(await old,{cancelled:true}); const final = await latest; eq(final.ledger.status,"verified");
  eq(app.q("MATCH (r:AnalysisRun {status:'building'}) RETURN count(r) AS n")[0].n,0);
  eq(app.exportResilience(b.analysis_id,"nodes").analysis_id,b.analysis_id);
  eq(app.exportResilience(b.analysis_id,"nodes").metric,"nodes");
  const c=final.pairs[0]; eq(app.previewResilience({analysis_id:final.analysis_id,candidate_id:c.candidate_id,metric:"buildings"}),true);
  const preview=app.analysisPreviewState(); eq(preview.interaction,true); eq(preview.hasPath,false); eq(preview.sites,["h"]); app.clearAnalysisPreview();
}
// ---- T16 randomized property tests on the production engine
{
  let cases = 0, withInteraction = 0, withJoint = 0, perSeedMs = [];
  for (let seed = 1; seed <= SEEDS; seed++) {
    const fx = randomFixture(seed), t0 = performance.now();
    try {
      const out = await compare("seed" + seed, fx, { materializeAll: seed % 10 === 0 });
      if (out) { cases++; if (out.res.pairs.some((p) => METRICS.some((m) => (p.metrics[m].combined_only ?? 0) > 0))) withInteraction++; if (out.res.candidates.some((c) => c.kind === "pair" && METRICS.some((m) => (c.metrics[m].joint_extra ?? 0) > 0))) withJoint++; }
    } catch (e) { e.message = `seed ${seed}: ${e.message}\n${JSON.stringify(randomFixture(seed))}`; throw e; }
    perSeedMs.push(performance.now() - t0);
  }
  console.log(`T16 production engine: ${cases} fixed-seed graphs (seeds 1-${SEEDS}), 0 mismatches; ${withInteraction} with combined-only loss, ${withJoint} with joint-only recovery`);
  assert.ok(cases >= 100 || SEEDS < 100);
}
console.log(`Resilience WASM integration passed (${checks} exact comparisons on the real Relate engine)`);
process.exit(0);
