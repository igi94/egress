// Pure set-algebra tests (T01-T10, T16) of web/resilience.js against the independent oracle.
// The engine here is backed by the oracle's own reachability, so this suite isolates the algebra,
// ordering, shortlist, cache, cancellation and validation logic. tests/resilience_wasm.mjs repeats the
// same fixtures with the production reachability on the real Relate WASM app.
import assert from "node:assert/strict";
import { METRIC_KEYS, makeScope, analyzeRestorations, analyzeInteractions, VariantCache, rankCandidates, rankInteractions, selectSingles, selectPairSubset, AnalysisError, candidateId, canonicalJson, fingerprint } from "../web/resilience.js";
import { fixtures, bigAssets, wideFixture, randomFixture, oracleLoss, oracleAnalysis, METRICS, oracleEngine } from "./resilience_oracle.mjs";

const scopeOf = (fx) => makeScope({ territory_id: "fixture", dataset_version: "v1", hazards: fx.actions.map((a) => ({ id: a.id, edges: a.edges, nodes: a.nodes })) });
const arr = (s) => [...s].sort((a, b) => (String(a) < String(b) ? -1 : 1));
let checks = 0;
const eq = (a, b, msg) => { checks++; assert.deepEqual(a, b, msg); };

// Full comparison of the production result with the oracle on one fixture: counts AND IDs.
async function compareAll(name, fx, { pairs = true } = {}) {
  const exp = oracleAnalysis(fx), scope = scopeOf(fx), engine = oracleEngine(fx);
  const metric = "buildings";
  const res = await analyzeRestorations(engine, { scope, metric }), inter = await analyzeInteractions(engine, { scope, metric, cache: res.cache });
  assert.equal(res.status, "complete", name);
  for (const c of res.candidates) {
    const e = exp.rest[JSON.stringify(c.action_ids)], d = res.detail.get(c.candidate_id);
    for (const m of METRICS) {
      const cm = c.metrics[m];
      if (e[m] === null) { eq(cm.available, false, `${name} ${m} unavailable`); eq(cm.recovered_count, null); continue; }
      eq(arr(d.gained[m]), e[m].recovered, `${name} ${c.action_ids} ${m} recovered IDs`);
      eq(cm.recovered_count, e[m].recovered.length, `${name} ${m} count`);
      eq(cm.remaining_loss_count, e[m].remaining);
      if (c.kind === "pair") { eq(arr(d.joint[m]), e[m].joint, `${name} ${m} joint`); eq(arr(d.overlap[m]), e[m].overlap, `${name} ${m} overlap`); eq(cm.joint_extra, e[m].joint.length); eq(cm.overlap_count, e[m].overlap.length); assert.ok(e[m].unionSubset); }
    }
  }
  for (const p of inter.pairs) {
    const e = exp.inter[JSON.stringify(p.action_ids)], d = inter.detail.get(p.candidate_id);
    for (const m of METRICS) {
      if (e[m] === null) { eq(p.metrics[m].available, false); continue; }
      eq(arr(d.sets[m].combined_only), e[m].combined, `${name} ${m} combined-only IDs`);
      eq(arr(d.sets[m].overlap), e[m].overlap, `${name} ${m} interaction overlap IDs`);
      eq([p.metrics[m].background_loss, p.metrics[m].a_increment, p.metrics[m].b_increment, p.metrics[m].both_increment, p.metrics[m].combined_only, p.metrics[m].overlap],
        [e[m].background, e[m].a, e[m].b, e[m].both, e[m].combined.length, e[m].overlap.length], `${name} ${m} interaction counts`);
      assert.ok(e[m].subsetOk);
    }
  }
  eq(res.candidates.length, fx.actions.length + (fx.actions.length > 1 ? fx.actions.length * (fx.actions.length - 1) / 2 : 0));
  return { res, inter, exp };
}
const find = (r, ids) => r.candidates.find((c) => JSON.stringify(c.action_ids) === JSON.stringify(ids));
const findI = (r, ids) => r.pairs.find((c) => JSON.stringify(c.action_ids) === JSON.stringify(ids));

// ---- T01 parallel routes
{
  const fx = fixtures.T01(), { res, inter } = await compareAll("T01", fx);
  const p = findI(inter, ["P", "Q"]).metrics.buildings;
  eq([p.background_loss, p.a_increment, p.b_increment, p.both_increment, p.combined_only, p.overlap], [0, 0, 0, 1, 1, 0], "T01 none/P/Q/both = 0/0/0/1");
  eq(find(res, ["P"]).metrics.buildings.recovered_count, 1); eq(find(res, ["Q"]).metrics.buildings.recovered_count, 1);
  const pair = find(res, ["P", "Q"]).metrics.buildings;
  eq([pair.recovered_count, pair.joint_extra, pair.overlap_count, pair.relation, pair.also_by_single], [1, 0, 1, "overlapping", true], "T01 pair");
}
// ---- T02 series
{
  const { res, inter } = await compareAll("T02", fixtures.T02());
  const p = findI(inter, ["P", "Q"]).metrics.buildings;
  eq([p.a_increment, p.b_increment, p.both_increment, p.combined_only, p.overlap], [1, 1, 1, 0, 1], "T02 interaction 1/1/1, combined-only 0, overlap 1");
  eq([find(res, ["P"]).metrics.buildings.recovered_count, find(res, ["Q"]).metrics.buildings.recovered_count], [0, 0]);
  const pair = find(res, ["P", "Q"]).metrics.buildings;
  eq([pair.recovered_count, pair.joint_extra, pair.relation, pair.also_by_single], [1, 1, "complementary", false], "T02 pair complementary");
}
// ---- T03 duplicate blocker
{
  const { res } = await compareAll("T03", fixtures.T03());
  eq([find(res, ["P"]).metrics.buildings.recovered_count, find(res, ["Q"]).metrics.buildings.recovered_count, find(res, ["P", "Q"]).metrics.buildings.recovered_count], [0, 0, 1], "T03");
  eq(find(res, ["P", "Q"]).metrics.buildings.joint_extra, 1);
}
// ---- T04 direction
{
  const fx = fixtures.T04(), { res } = await compareAll("T04", fx), scope = scopeOf(fx);
  const L = oracleLoss(fx, ["P", "Q"]);
  eq([L.buildings.length, L.responders], [0, ["h"]], "T04 exit access preserved; responder cannot reach h (no reverse edge inferred)");
  eq(res.current_loss_counts.buildings, 0); eq(res.current_loss_counts.responders, 1);
  assert.equal(find(res, ["P"]).metrics.responders.recovered_count, 1);
}
// ---- T05 multi-access / unmapped / unreachable
{
  const fx = fixtures.T05(), { res } = await compareAll("T05", fx);
  const L = oracleLoss(fx, ["P", "Z"]);
  eq(L.buildings, ["single"], "T05 only the single-access site is cut");
  eq(res.current_loss_counts.buildings, 1);
}
// ---- T06 >=205 affected assets: exact membership, no 200-id sample influence
{
  const fx = bigAssets(205), { res, inter } = await compareAll("T06", fx), d = res.detail.get(find(res, ["P", "Q"]).candidate_id);
  eq(d.gained.buildings.size, 205); eq(findI(inter, ["P", "Q"]).metrics.buildings.combined_only, 205);
  eq(find(res, ["P"]).metrics.buildings.recovered_count, 205);
}
// ---- T07 null versus measured zero; overlapping roles never summed
{
  const fx = fixtures.T07(), { res } = await compareAll("T07", fx);
  const c = find(res, ["P", "Q"]).metrics;
  eq([c.fuel.available, c.fuel.recovered_count], [false, null], "T07 fuel is null, not zero");
  eq([c.healthcare.available, c.healthcare.recovered_count], [true, 2], "T07 healthcare measured (two sites lose the clinic)");
  assert.ok(c.buildings.recovered_count >= 1 && c.services.recovered_count >= 0);
  // measured zero is a different state from unavailable: same layers, actions that block nothing
  const fz = fixtures.T07(); fz.actions.forEach((a) => { a.edges = []; });
  const rz = await analyzeRestorations(oracleEngine(fz), { scope: scopeOf(fz), metric: "healthcare" }), cz = rz.candidates[0].metrics;
  eq([cz.healthcare.available, cz.healthcare.recovered_count, cz.fuel.available, cz.fuel.recovered_count], [true, 0, false, null], "T07 measured zero vs unavailable");
  eq(rankCandidates(rz.candidates, "fuel")[0].metrics.fuel.available, false);
  const ranked = rankCandidates(res.candidates, "fuel");
  eq(ranked.map((r) => r.action_ids.length), [1, 1, 2], "T07 null-valued metrics keep stable order");
  eq(res.current_loss_counts.fuel, null);
}
// ---- T08 fixed background
{
  const { inter } = await compareAll("T08", fixtures.T08());
  const m = findI(inter, ["P", "Q"]).metrics.buildings;
  eq([m.background_loss, m.a_increment, m.b_increment, m.both_increment, m.combined_only], [1, 0, 0, 0, 0], "T08 no spurious interaction when h is already cut");
}
{
  const { res } = await compareAll("T08b", fixtures.T08b());
  const pair = find(res, ["P", "Q"]).metrics.buildings;
  eq([pair.recovered_count, pair.remaining_loss_count], [0, 1], "T08b third blocker keeps the shared segment closed");
}
// ---- T09 zones
{
  const { res } = await compareAll("T09", fixtures.T09());
  eq([find(res, ["P"]).metrics.zones.recovered_count, find(res, ["Q"]).metrics.zones.recovered_count, find(res, ["P", "Q"]).metrics.zones.recovered_count], [0, 0, 1], "T09 zone regained only after the last isolated junction");
  assert.ok(!("population" in find(res, ["P", "Q"]).metrics.zones));
}
// ---- T10 candidate universe > 12 and > 20
{
  const fx14 = wideFixture(10, 4), exp14 = await analyzeRestorations(oracleEngine(fx14), { scope: scopeOf(fx14), metric: "buildings" });
  eq(exp14.coverage.eligible_actions, 14); eq(exp14.coverage.tested_singles, 14);
  eq(exp14.coverage.pair_action_ids.length, 12); eq(exp14.coverage.tested_pairs, 66); eq(exp14.coverage.eligible_pairs, 91); eq(exp14.coverage.exhaustive, false);
  const zeros = exp14.coverage.pair_action_ids.filter((id) => id.startsWith("D"));
  eq(zeros, ["D00", "D01", "D02", "D03"], "T10 zero-recovery singles are kept in the pair shortlist");
  eq(exp14.coverage.pair_action_ids.filter((id) => id.startsWith("A")), ["A00", "A01", "A02", "A03", "A04", "A05", "A06", "A07"], "T10 tie order is stable");
  assert.ok(exp14.warnings.some((w) => /not exhaustive/.test(w)));
  const fx22 = wideFixture(14, 8), r22 = await analyzeRestorations(oracleEngine(fx22), { scope: scopeOf(fx22), metric: "buildings" });
  eq([r22.coverage.eligible_actions, r22.coverage.tested_singles, r22.coverage.tested_pairs, r22.coverage.eligible_pairs], [22, 20, 66, 231], "T10 22 actions");
  const again = await analyzeRestorations(oracleEngine(fx22), { scope: scopeOf(fx22), metric: "buildings" });
  eq(again.candidates.map((c) => c.candidate_id), r22.candidates.map((c) => c.candidate_id), "T10 deterministic");
  const sub = await analyzeRestorations(oracleEngine(fx14), { scope: scopeOf(fx14), metric: "buildings", actionIds: ["A00", "A01", "D00"] });
  eq(sub.coverage.tested_pairs, 3);
  eq(sub.candidates.filter(c=>c.kind==="single").map(c=>c.action_ids[0]),["A00","A01","D00"]); eq(sub.coverage.tested_singles,3);
  const outside=await analyzeRestorations(oracleEngine(fx22),{scope:scopeOf(fx22),actionIds:["D06","D07"],singlesOnly:true});
  eq(outside.candidates.map(c=>c.action_ids),[["D06"],["D07"]]); eq(outside.coverage.tested_pairs,0); eq(outside.cache.stats.computed,3);
  await assert.rejects(analyzeRestorations(oracleEngine(fx14), { scope: scopeOf(fx14), metric: "buildings", actionIds: ["A00", "nope"] }), AnalysisError);
  const i14 = await analyzeInteractions(oracleEngine(fx14), { scope: scopeOf(fx14), metric: "buildings" });
  eq(i14.coverage.pair_action_ids, exp14.coverage.pair_action_ids, "interaction analysis uses the same declared shortlist");
}
// ---- validation, cache reuse, cancellation, monotonicity
{
  const fx = fixtures.T01(), seen = [];
  const engine = oracleEngine(fx, { onEvaluate: (r) => seen.push(r.join("+")) });
  const res = await analyzeRestorations(engine, { scope: scopeOf(fx), metric: "buildings" });
  const before = seen.length;
  await analyzeInteractions(engine, { scope: scopeOf(fx), metric: "buildings", cache: res.cache });
  eq(seen.length, before, "interaction analysis reuses every variant of the restoration run (no extra routing)");
  eq(seen.sort(), ["", "P", "P+Q", "Q"].sort());
  // cancellation through scope change: nothing is returned, no partial result
  let alive = true; const e2 = oracleEngine(fx, { alive: () => alive }); e2.yieldToHost = async () => { alive = false; };
  eq(await analyzeRestorations(e2, { scope: scopeOf(fx) }), { cancelled: true });
  const ac = new AbortController(); ac.abort();
  eq(await analyzeInteractions(oracleEngine(fx), { scope: scopeOf(fx), signal: ac.signal }), { cancelled: true });
  // a non-monotone engine is an error, never clamped
  const bad = oracleEngine(fx); const ev = bad.evaluate; bad.evaluate = (r) => { const out = ev(r); if (r.length === 1) out.sets.buildings = new Set([...out.sets.buildings, "ghost"]); return out; };
  await assert.rejects(analyzeRestorations(bad, { scope: scopeOf(fx) }), (e) => e instanceof AnalysisError && e.code === "monotonicity_violation");
  // empty / single obstacle
  const empty = { ...fx, actions: [] };
  eq((await analyzeRestorations(oracleEngine(empty), { scope: scopeOf(empty) })).status, "empty");
  const one = { ...fx, actions: [fx.actions[0]] }, r1 = await analyzeRestorations(oracleEngine(one), { scope: scopeOf(one) });
  eq([r1.candidates.length, r1.coverage.eligible_pairs, (await analyzeInteractions(oracleEngine(one), { scope: scopeOf(one) })).status], [1, 0, "unavailable"]);
  // identity: candidate IDs depend on scope + sorted actions, never on order or labels
  const s = scopeOf(fx);
  eq(candidateId(s, "restoration", ["Q", "P"]), candidateId(s, "restoration", ["P", "Q"]));
  assert.notEqual(candidateId(s, "restoration", ["P", "Q"]), candidateId(s, "interaction", ["P", "Q"]));
  eq(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}');
  assert.notEqual(fingerprint({ h: [1] }), fingerprint({ h: [2] }));
  // ranking: descending count, null last, fewer actions first, canonical ids
  const rk = rankCandidates(res.candidates, "buildings").map((c) => c.action_ids.join("+"));
  eq(rk, ["P", "Q", "P+Q"], "equal counts: fewer actions first, then canonical IDs");
}
// ---- T16 randomized property tests
{
  let cases = 0, withInteraction = 0, withJoint = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const fx = randomFixture(seed);
    try { const { inter, res } = await compareAll("random seed " + seed, fx); cases++;
      if (inter.pairs.some((p) => METRICS.some((m) => (p.metrics[m].combined_only ?? 0) > 0))) withInteraction++;
      if (res.candidates.some((c) => c.kind === "pair" && METRICS.some((m) => (c.metrics[m].joint_extra ?? 0) > 0))) withJoint++;
    } catch (e) { e.message = `seed ${seed}: ${e.message}\n${JSON.stringify(fx)}`; throw e; }
  }
  console.log(`T16 randomized: ${cases} fixed-seed graphs (seeds 1-150), 0 mismatches; ${withInteraction} with combined-only loss, ${withJoint} with joint-only recovery`);
  assert.ok(cases >= 100 && withInteraction > 5 && withJoint > 5);
}
console.log(`Resilience pure/oracle tests passed (${checks} exact comparisons)`);
