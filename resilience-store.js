// Relate graph ledger for resilience analyses. Every function takes `q(cypher, params) -> rows` (the app's Relate runner),
// so the same code runs on the live in-browser engine and on a bare engine in tests.
// The ledger is DERIVED analysis history, never mapped fact: AnalysisRun/Candidate/Action/Metric/Segment nodes and the
// relationships from them to territorial entities. It is the only thing this module writes; territorial nodes and
// relationships, hazards, flags and the share state are never modified. Reads accept only the named, parameterised
// queries below. Neither the user nor a language model can supply Cypher text.
import { METRIC_KEYS, sortedIds } from "./resilience.js";

export const LEDGER_MAX_RUNS = 3;
export const BATCH = 1000;
export const MEMBERSHIP_BUDGET = 120_000; // relationships per run, chosen from measured browser memory (see docs/RESILIENCE_BENCHMARK.md)
export const LEDGER_LABELS = ["AnalysisMetric", "AnalysisCandidate", "AnalysisAction", "AnalysisSegment", "AnalysisRun"];
const TARGET = { nodes: { label: "Junction", key: "id" }, zones: { label: "CensusBlock", key: "id" } };
const targetOf = (metric) => TARGET[metric] ?? { label: "Asset", key: "id" };

export function ensureSchema(q) {
  for (const [label, prop] of [["AnalysisRun", "id"], ["AnalysisCandidate", "id"], ["AnalysisMetric", "id"], ["AnalysisAction", "id"], ["AnalysisSegment", "id"], ["Junction", "id"]])
    q(`CREATE INDEX ${label.toLowerCase()}_${prop} IF NOT EXISTS FOR (n:${label}) ON (n.${prop})`);
}
export const listRuns = (q) => q("MATCH (r:AnalysisRun) RETURN r.id AS id, r.status AS status, r.created_at AS created_at, r.scenario_fingerprint AS scenario_fingerprint, r.dataset_version AS dataset_version, r.territory_id AS territory_id, r.revision AS revision, r.metric AS metric, r.tested AS tested, r.eligible AS eligible, r.seq AS seq ORDER BY r.seq, r.id");

// Removes ONLY analysis nodes and relationships of one run. Territorial objects are never touched.
export function deleteRun(q, runId) {
  for (const label of LEDGER_LABELS) q(`MATCH (n:${label} {run_id:$run}) DETACH DELETE n`, { run: runId });
}
export function evictOldRuns(q, keep = LEDGER_MAX_RUNS - 1) {
  const done = listRuns(q).filter((r) => r.status === "verified");
  const dropped = [];
  while (done.length > keep) { const old = done.shift(); deleteRun(q, old.id); dropped.push(old.id); }
  return dropped;
}
const chunks = function* (rows, size = BATCH) { for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size); };

const candidateKind = (c) => c.kind === "single" ? "restoration_single" : c.kind === "pair" ? "restoration_pair" : "interaction_pair";
const metricRow = (runId, c, m, v, extra = {}) => ({ id: `${runId}|${c.candidate_id}|${m}`, run_id: runId, candidate_id: c.candidate_id, key: m, available: !!v.available, reason: v.reason ?? "",
  recovered_count: v.recovered_count ?? -1, remaining_loss_count: v.remaining_loss_count ?? -1, joint_extra: v.joint_extra ?? -1, overlap_count: v.overlap_count ?? v.overlap ?? -1,
  background_loss: v.background_loss ?? -1, a_increment: v.a_increment ?? -1, b_increment: v.b_increment ?? -1, both_increment: v.both_increment ?? -1, combined_only: v.combined_only ?? -1,
  current_count: extra.current ?? -1, baseline_count: 0, variant_count: v.remaining_loss_count ?? -1, membership_status: v.available ? "not_materialized" : "unavailable" });

/**
 * Write one analysis run (restoration + interaction candidates) in staged mode: status "building" -> "verified".
 * Throws on any failure after removing everything the run created (the previous runs and the live scenario are untouched).
 * `run` = { id, scope, metric, restoration, interaction, actions:[{id,label,kind,definition,definition_hash,segments:[{stable_id,from_id,to_id,physical_id}],junctions:[osm ids]}],
 *           currentCounts, createdAt, dataset:{territory_id,version} }
 */
export async function writeRun(q, run, { isCurrent = () => true, yieldToHost = async () => {}, deferVerification = false } = {}) {
  ensureSchema(q);
  if (q("MATCH (r:AnalysisRun {id:$id}) RETURN count(r) AS n",{id:run.id})[0].n) throw Error("Analysis run ID already exists; prior run preserved.");
  const fail = (message) => { deleteRun(q, run.id); throw new Error(message); };
  const check = async () => { await yieldToHost(); if (!isCurrent()) { deleteRun(q, run.id); return false; } return true; };
  try {
    const { scope, restoration, interaction } = run;
    const candidates = [...(restoration?.candidates ?? []).map((c) => ({ ...c, kind: c.kind })), ...(interaction?.pairs ?? []).map((c) => ({ ...c, kind: "interaction" }))];
    q("CREATE (r:AnalysisRun {id:$id, run_id:$id, territory_id:$t, dataset_version:$v, scenario_fingerprint:$f, revision:$rev, algorithm_version:$alg, kind:'resilience', status:'building', created_at:$at, seq:$seq, metric:$metric, eligible:$eligible, tested:$tested, selection_rule:$rule, exhaustive:$ex, schema_version:$schema})",
      { id: run.id, t: scope.territory_id, v: scope.dataset_version, f: scope.scenario_fingerprint, rev: scope.scenario_revision, alg: scope.algorithm_version, at: run.createdAt, seq: run.seq ?? 0, metric: run.metric,
        eligible: restoration.coverage.eligible_actions, tested: candidates.length, rule: restoration.coverage.selection_rule, ex: !!restoration.coverage.exhaustive, schema: scope.analysis_schema_version });
    q("MATCH (r:AnalysisRun {id:$id}), (d:Dataset {territory_id:$t, version:$v}) CREATE (r)-[:EVALUATED_WITH]->(d)", { id: run.id, t: scope.territory_id, v: scope.dataset_version });
    // actions: immutable copies scoped to the run, so they survive later edits of the live hazards
    const actionRows = run.actions.map((a) => ({ id: `${run.id}|${a.id}`, run_id: run.id, hazard_id: a.id, kind: a.kind, label: a.label, definition_json: JSON.stringify(a.definition), definition_hash: a.definition_hash,
      blocked_segments: a.segments.length, blocked_junctions: a.junctions.length }));
    for (const part of chunks(actionRows)) q("UNWIND $rows AS x CREATE (:AnalysisAction {id:x.id, run_id:x.run_id, hazard_id:x.hazard_id, kind:x.kind, label:x.label, definition_json:x.definition_json, definition_hash:x.definition_hash, blocked_segments:x.blocked_segments, blocked_junctions:x.blocked_junctions})", { rows: part });
    const segments = new Map();
    for (const a of run.actions) for (const s of a.segments) if (!segments.has(s.stable_id)) segments.set(s.stable_id, s);
    const segRows = [...segments.values()].map((s) => ({ id: `${run.id}|${s.stable_id}`, run_id: run.id, stable_id: s.stable_id, dataset_version: scope.dataset_version, from_id: s.from_id, to_id: s.to_id, physical_id: s.physical_id }));
    for (const part of chunks(segRows)) {
      if (!(await check())) return { cancelled: true };
      q("UNWIND $rows AS x CREATE (:AnalysisSegment {id:x.id, run_id:x.run_id, stable_id:x.stable_id, dataset_version:x.dataset_version, from_id:x.from_id, to_id:x.to_id, physical_id:x.physical_id})", { rows: part });
    }
    const linkSeg = run.actions.flatMap((a) => a.segments.map((s) => ({ a: `${run.id}|${a.id}`, s: `${run.id}|${s.stable_id}` })));
    for (const part of chunks(linkSeg)) { if (!(await check())) return { cancelled: true }; q("UNWIND $rows AS x MATCH (a:AnalysisAction {id:x.a}), (s:AnalysisSegment {id:x.s}) CREATE (a)-[:BLOCKED_SEGMENT]->(s)", { rows: part }); }
    const endpoints = [...segments.values()].flatMap((s) => [{ s: `${run.id}|${s.stable_id}`, j: s.from_id, rel: "FROM" }, { s: `${run.id}|${s.stable_id}`, j: s.to_id, rel: "TO" }]);
    for (const rel of ["FROM", "TO"]) for (const part of chunks(endpoints.filter((e) => e.rel === rel)))
      q(`UNWIND $rows AS x MATCH (s:AnalysisSegment {id:x.s}), (j:Junction {id:x.j}) CREATE (s)-[:${rel}]->(j)`, { rows: part });
    const linkJ = run.actions.flatMap((a) => a.junctions.map((j) => ({ a: `${run.id}|${a.id}`, j })));
    for (const part of chunks(linkJ)) q("UNWIND $rows AS x MATCH (a:AnalysisAction {id:x.a}), (j:Junction {id:x.j}) CREATE (a)-[:BLOCKED_JUNCTION]->(j)", { rows: part });
    // candidates and metric summaries for EVERY tested candidate
    const candRows = candidates.map((c) => ({ id: c.candidate_id, run_id: run.id, kind: candidateKind(c), action_count: c.action_ids.length,
      label: c.action_ids.map((id) => run.actions.find((a) => a.id === id)?.label ?? id).join(" + "), action_key: c.action_ids.join("|"),
      signature: c.action_ids.map((id) => run.actions.find((a) => a.id === id)?.definition_hash).sort().join("|"), membership_status: "not_materialized" }));
    for (const part of chunks(candRows)) q("UNWIND $rows AS x CREATE (:AnalysisCandidate {id:x.id, run_id:x.run_id, kind:x.kind, action_count:x.action_count, label:x.label, action_key:x.action_key, signature:x.signature, membership_status:x.membership_status})", { rows: part });
    q("MATCH (r:AnalysisRun {id:$id}), (c:AnalysisCandidate {run_id:$id}) CREATE (r)-[:EVALUATED]->(c)", { id: run.id });
    const incl = candidates.flatMap((c) => c.action_ids.map((id) => ({ c: c.candidate_id, a: `${run.id}|${id}` })));
    for (const part of chunks(incl)) q("UNWIND $rows AS x MATCH (c:AnalysisCandidate {id:x.c, run_id:$run}), (a:AnalysisAction {id:x.a}) CREATE (c)-[:INCLUDES_ACTION]->(a)", { rows: part, run: run.id });
    const metricRows = candidates.flatMap((c) => METRIC_KEYS.map((m) => metricRow(run.id, c, m, c.metrics[m], { current: run.currentCounts[m] ?? -1 })));
    for (const part of chunks(metricRows)) {
      if (!(await check())) return { cancelled: true };
      q("UNWIND $rows AS x CREATE (:AnalysisMetric {id:x.id, run_id:x.run_id, candidate_id:x.candidate_id, key:x.key, available:x.available, reason:x.reason, recovered_count:x.recovered_count, remaining_loss_count:x.remaining_loss_count, joint_extra:x.joint_extra, overlap_count:x.overlap_count, background_loss:x.background_loss, a_increment:x.a_increment, b_increment:x.b_increment, both_increment:x.both_increment, combined_only:x.combined_only, current_count:x.current_count, baseline_count:x.baseline_count, variant_count:x.variant_count, membership_status:x.membership_status})", { rows: part });
    }
    q("MATCH (c:AnalysisCandidate {run_id:$id}), (m:AnalysisMetric {run_id:$id}) WHERE m.candidate_id = c.id CREATE (c)-[:HAS_METRIC]->(m)", { id: run.id });
    // verify the summaries independently before the run becomes visible to reads
    const [counts] = q("MATCH (c:AnalysisCandidate {run_id:$id}) WITH count(c) AS cand MATCH (m:AnalysisMetric {run_id:$id}) WITH cand, count(m) AS met MATCH (a:AnalysisAction {run_id:$id}) RETURN cand, met, count(a) AS act", { id: run.id });
    if (counts.cand !== candidates.length || counts.met !== candidates.length * METRIC_KEYS.length || counts.act !== run.actions.length)
      fail(`Ledger verification failed: wrote ${JSON.stringify(counts)}, expected ${candidates.length} candidates, ${candidates.length * METRIC_KEYS.length} metrics, ${run.actions.length} actions`);
    const [rels] = q("MATCH (:AnalysisRun {id:$id})-[:EVALUATED]->(:AnalysisCandidate)-[h:HAS_METRIC]->(:AnalysisMetric) RETURN count(h) AS n", { id: run.id });
    if (rels.n !== candidates.length * METRIC_KEYS.length) fail("Ledger verification failed: HAS_METRIC relationship count mismatch");
    const links = q("MATCH (c:AnalysisCandidate {run_id:$run})-[:INCLUDES_ACTION]->(a:AnalysisAction) RETURN c.id AS c,a.hazard_id AS a,a.run_id AS run",{run:run.id});
    const actual = links.map(x=>JSON.stringify([x.c,x.a,x.run])).sort();
    const expected = candidates.flatMap(c=>c.action_ids.map(a=>JSON.stringify([c.candidate_id,a,run.id]))).sort();
    if (JSON.stringify(actual)!==JSON.stringify(expected)) fail("Ledger verification failed: incorrect candidate/action links");
    if (!isCurrent()) { deleteRun(q,run.id); return {cancelled:true}; }
    if (!deferVerification) q("MATCH (r:AnalysisRun {id:$id}) SET r.status = 'verified'", { id: run.id });
    return { written: { actions: run.actions.length, segments: segRows.length, candidates: candidates.length, metrics: metricRows.length } };
  } catch (error) {
    deleteRun(q, run.id);
    throw error;
  }
}

/**
 * Materialize exact distinct membership for one candidate, then compare native DISTINCT counts with the engine's sets.
 * `detail` is the engine's private entry (gained/joint/overlap or interaction sets). Returns a per-metric verification.
 */
export async function materializeCandidate(q, runId, candidate, detail, { isCurrent = () => true, yieldToHost = async () => {}, budget = MEMBERSHIP_BUDGET } = {}) {
  const wanted = [];
  for (const m of METRIC_KEYS) {
    if (candidate.metrics[m]?.available === false) continue;
    if (detail.kind === "interaction") {
      const s = detail.sets[m];
      wanted.push([m, "JOINT_ONLY", s.combined_only], [m, "OVERLAPS", s.overlap], [m, "LOSES", s.both]);
    } else {
      wanted.push([m, "RECOVERS", detail.gained[m]]);
      if (detail.kind === "pair") wanted.push([m, "JOINT_ONLY", detail.joint[m]], [m, "OVERLAPS", detail.overlap[m]]);
    }
  }
  const total = wanted.reduce((n, [, , set]) => n + set.size, 0);
  const existing = q("MATCH (c:AnalysisCandidate {id:$id, run_id:$run}) RETURN c.membership_status AS s", { id: candidate.candidate_id, run: runId })[0];
  if (!existing) return { status: "unknown_candidate" };
  if (existing.s === "complete") return { status: "complete", already: true, relationships: total };
  if (!isCurrent()) return { cancelled: true };
  const [used] = q("MATCH (r:AnalysisRun {id:$run}) RETURN coalesce(r.membership_rels, 0) AS n", { run: runId });
  if (used.n + total > budget) {
    q("MATCH (c:AnalysisCandidate {id:$id, run_id:$run}) SET c.membership_status = 'not_materialized_over_budget'", { id: candidate.candidate_id, run: runId });
    return { status: "not_materialized_over_budget", needed: total, used: used.n, budget };
  }
  q("MATCH (c:AnalysisCandidate {id:$id, run_id:$run}) SET c.membership_status = 'building'", { id: candidate.candidate_id, run: runId });
  try {
    for (const [m, rel, set] of wanted) {
      const { label, key } = targetOf(m), ids = [...set];
      for (const part of chunks(ids)) {
        if (!(await (async () => { await yieldToHost(); return isCurrent(); })())) throw Object.assign(new Error("cancelled"), { cancelled: true });
        q(`UNWIND $ids AS id MATCH (m:AnalysisMetric {id:$mid}), (t:${label} {${key}:id}) CREATE (m)-[:${rel}]->(t)`, { ids: part, mid: `${runId}|${candidate.candidate_id}|${m}` });
      }
    }
    // Independent check: native DISTINCT counts must equal the exact engine sets, per metric and relationship.
    const verification = {};
    let ok = true;
    for (const [m, rel, set] of wanted) {
      const { label } = targetOf(m);
      const native = q(`MATCH (:AnalysisMetric {id:$mid})-[:${rel}]->(t:${label}) RETURN t.${targetOf(m).key} AS id`, { mid: `${runId}|${candidate.candidate_id}|${m}` });
      const nativeIds = new Set(native.map((r) => r.id));
      verification[`${m}.${rel}`] = { engine: set.size, native_distinct: nativeIds.size, relationships: native.length, match: nativeIds.size === set.size && native.length === set.size && [...set].every((id) => nativeIds.has(id)) };
      ok &&= verification[`${m}.${rel}`].match;
    }
    if (!ok) {
      q("MATCH (m:AnalysisMetric {candidate_id:$id, run_id:$run})-[r:RECOVERS|JOINT_ONLY|OVERLAPS|LOSES]->() DELETE r", { id: candidate.candidate_id, run: runId });
      q("MATCH (c:AnalysisCandidate {id:$id, run_id:$run}) SET c.membership_status = 'verification_failed'", { id: candidate.candidate_id, run: runId });
      return { status: "verification_failed", verification };
    }
    if (!isCurrent()) throw Object.assign(new Error("cancelled"), { cancelled: true });
    q("MATCH (m:AnalysisMetric {candidate_id:$id, run_id:$run}) WHERE m.available = true SET m.membership_status = 'complete'", { id: candidate.candidate_id, run: runId });
    q("MATCH (c:AnalysisCandidate {id:$id, run_id:$run}) SET c.membership_status = 'complete'", { id: candidate.candidate_id, run: runId });
    q("MATCH (r:AnalysisRun {id:$run}) SET r.membership_rels = $n", { run: runId, n: used.n + total });
    return { status: "complete", relationships: total, verification };
  } catch (error) {
    q("MATCH (m:AnalysisMetric {candidate_id:$id, run_id:$run})-[r:RECOVERS|JOINT_ONLY|OVERLAPS|LOSES]->() DELETE r", { id: candidate.candidate_id, run: runId });
    q("MATCH (c:AnalysisCandidate {id:$id, run_id:$run}) SET c.membership_status = 'not_materialized'", { id: candidate.candidate_id, run: runId });
    if (error.cancelled) return { cancelled: true };
    throw error;
  }
}

/* ---------- named, parameterised read queries (the only reads the UI and the assistant can trigger) ---------- */
const PAGE = 25;
export const QUERIES = {
  rank_restoration_pairs: {
    title: "Which two actions jointly recover the most access?",
    cypher: "MATCH (r:AnalysisRun {id:$run})-[:EVALUATED]->(c:AnalysisCandidate)-[:HAS_METRIC]->(m:AnalysisMetric {key:$metric}) WHERE r.status = 'verified' AND c.kind = 'restoration_pair' AND m.available = true RETURN c.id AS id, c.label AS label, m.recovered_count AS recovered, m.joint_extra AS joint_extra, m.overlap_count AS overlap, c.membership_status AS membership, c.action_key AS action_key ORDER BY recovered DESC, action_key ASC LIMIT $limit",
    params: ["run", "metric", "limit"], note: "Summaries exist for every tested pair; exact membership only for materialized candidates." },
  rank_interaction_pairs: {
    title: "Which pairs of actions only cause loss together?",
    cypher: "MATCH (r:AnalysisRun {id:$run})-[:EVALUATED]->(c:AnalysisCandidate)-[:HAS_METRIC]->(m:AnalysisMetric {key:$metric}) WHERE r.status = 'verified' AND c.kind = 'interaction_pair' AND m.available = true RETURN c.id AS id, c.label AS label, m.combined_only AS combined_only, m.both_increment AS both_increment, m.a_increment AS a_increment, m.b_increment AS b_increment, m.overlap_count AS overlap, m.background_loss AS background_loss, c.membership_status AS membership, c.action_key AS action_key ORDER BY combined_only DESC, both_increment DESC, action_key ASC LIMIT $limit",
    params: ["run", "metric", "limit"], note: "Relative to a fixed background (the other active actions stay in force)." },
  joint_only_assets: {
    title: "Which sites recover only when both selected actions are removed?",
    cypher: "MATCH (c:AnalysisCandidate {id:$candidate, run_id:$run})-[:HAS_METRIC]->(m:AnalysisMetric {key:$metric})-[:JOINT_ONLY]->(a:Asset)-[acc:ACCESSES]->(j:Junction) OPTIONAL MATCH (a)-[:FROM_SOURCE]->(s:Source) RETURN DISTINCT a.id AS site, a.name AS name, j.id AS access_node, s.title AS source ORDER BY site, access_node SKIP $skip LIMIT $limit",
    params: ["run", "candidate", "metric", "skip", "limit"], note: "Joint-only (restoration pair) or combined-only (interaction pair) members, with their original access junctions and source." },
  joint_only_total: {
    title: "Distinct count of joint-only members",
    cypher: "MATCH (c:AnalysisCandidate {id:$candidate, run_id:$run})-[:HAS_METRIC]->(m:AnalysisMetric {key:$metric})-[:JOINT_ONLY]->(t) RETURN count(DISTINCT t) AS distinct_members, count(t) AS relationships",
    params: ["run", "candidate", "metric"], note: "Native DISTINCT count compared with the engine count." },
  joint_only_nodes: {
    title: "Road nodes that change only together",
    cypher: "MATCH (c:AnalysisCandidate {id:$candidate, run_id:$run})-[:HAS_METRIC]->(m:AnalysisMetric {key:'nodes'})-[:JOINT_ONLY]->(j:Junction) RETURN DISTINCT j.id AS node ORDER BY node SKIP $skip LIMIT $limit",
    params: ["run", "candidate", "skip", "limit"], note: "" },
  joint_only_zones: {
    title: "Census zones that change only together",
    cypher: "MATCH (c:AnalysisCandidate {id:$candidate, run_id:$run})-[:HAS_METRIC]->(m:AnalysisMetric {key:'zones'})-[:JOINT_ONLY]->(z:CensusBlock) OPTIONAL MATCH (z)-[:FROM_SOURCE]->(s:Source) RETURN DISTINCT z.id AS zone, z.population AS population_context, s.title AS source ORDER BY zone SKIP $skip LIMIT $limit",
    params: ["run", "candidate", "skip", "limit"], note: "Whole-zone population is context, not people rescued." },
  shared_sites: {
    title: "Which sites do two analyses share?",
    cypher: "MATCH (c1:AnalysisCandidate {id:$a, run_id:$run})-[:HAS_METRIC]->(m1:AnalysisMetric {key:$metric})-[:RECOVERS]->(a:Asset)<-[:RECOVERS]-(m2:AnalysisMetric {key:$metric})<-[:HAS_METRIC]-(c2:AnalysisCandidate {id:$b, run_id:$run}) RETURN count(DISTINCT a) AS common_sites",
    params: ["run", "a", "b", "metric"], note: "Both candidates must have complete materialized membership." },
  shared_site_rows: {
    title: "Shared sites with access junctions and provenance",
    cypher: "MATCH (c1:AnalysisCandidate {id:$a, run_id:$run})-[:HAS_METRIC]->(m1:AnalysisMetric {key:$metric})-[:RECOVERS]->(a:Asset)<-[:RECOVERS]-(m2:AnalysisMetric {key:$metric})<-[:HAS_METRIC]-(c2:AnalysisCandidate {id:$b, run_id:$run}) MATCH (a)-[:ACCESSES]->(j:Junction) OPTIONAL MATCH (a)-[:FROM_SOURCE]->(s:Source) RETURN DISTINCT a.id AS site, j.id AS access_node, s.title AS source ORDER BY site, access_node SKIP $skip LIMIT $limit",
    params: ["run", "a", "b", "metric", "skip", "limit"], note: "" },
  still_blocked_segments: {
    title: "Which segments stay blocked after one action is removed?",
    cypher: "MATCH (a1:AnalysisAction {run_id:$run})-[:BLOCKED_SEGMENT]->(s:AnalysisSegment)<-[:BLOCKED_SEGMENT]-(a2:AnalysisAction {run_id:$run}) WHERE a1.hazard_id <> a2.hazard_id RETURN s.stable_id AS segment, s.physical_id AS physical_segment, a1.hazard_id AS removed, a2.hazard_id AS still_blocked_by ORDER BY segment, removed, still_blocked_by SKIP $skip LIMIT $limit",
    params: ["run", "skip", "limit"], note: "Each row: removing `removed` does not reopen the directed segment because `still_blocked_by` also blocks it." },
  remaining_blockers: {
    title: "Directed segments still directly blocked after selected removals",
    cypher: "MATCH (a:AnalysisAction {run_id:$run})-[:BLOCKED_SEGMENT]->(s:AnalysisSegment)<-[:BLOCKED_SEGMENT]-(b:AnalysisAction {run_id:$run}) WHERE a.hazard_id IN $removed AND NOT (b.hazard_id IN $removed) RETURN DISTINCT s.stable_id AS segment, b.hazard_id AS still_blocked_by ORDER BY segment, still_blocked_by SKIP $skip LIMIT $limit",
    params: ["run", "removed", "skip", "limit"], note: "Direct segment blockers only; endpoint junction closures are separate." },
  remaining_blockers_total: {
    title: "Distinct directly blocked segments remaining",
    cypher: "MATCH (a:AnalysisAction {run_id:$run})-[:BLOCKED_SEGMENT]->(s:AnalysisSegment)<-[:BLOCKED_SEGMENT]-(b:AnalysisAction {run_id:$run}) WHERE a.hazard_id IN $removed AND NOT (b.hazard_id IN $removed) RETURN count(DISTINCT s) AS total",
    params: ["run", "removed"], note: "Direct segment blockers only." },
  action_segments: {
    title: "Blocked segments of an action",
    cypher: "MATCH (a:AnalysisAction {id:$action, run_id:$run})-[:BLOCKED_SEGMENT]->(s:AnalysisSegment)-[:FROM]->(f:Junction) MATCH (s)-[:TO]->(t:Junction) RETURN s.stable_id AS segment, f.id AS from_node, t.id AS to_node ORDER BY segment SKIP $skip LIMIT $limit",
    params: ["run", "action", "skip", "limit"], note: "" },
  candidate_metrics: {
    title: "All metrics of one candidate",
    cypher: "MATCH (c:AnalysisCandidate {id:$candidate, run_id:$run})-[:HAS_METRIC]->(m:AnalysisMetric) RETURN m.key AS metric, m.available AS available, m.reason AS reason, m.recovered_count AS recovered, m.joint_extra AS joint_extra, m.overlap_count AS overlap, m.remaining_loss_count AS remaining, m.combined_only AS combined_only, m.membership_status AS membership ORDER BY metric",
    params: ["run", "candidate"], note: "" },
  compare_runs: {
    title: "Compare two saved analyses of the same dataset",
    cypher: "MATCH (r1:AnalysisRun {id:$a})-[:EVALUATED]->(c1:AnalysisCandidate)-[:HAS_METRIC]->(m1:AnalysisMetric {key:$metric}) MATCH (r2:AnalysisRun {id:$b})-[:EVALUATED]->(c2:AnalysisCandidate)-[:HAS_METRIC]->(m2:AnalysisMetric {key:$metric}) WHERE r1.status = 'verified' AND r2.status = 'verified' AND r1.dataset_version = r2.dataset_version AND r1.territory_id = r2.territory_id AND c1.signature = c2.signature AND c1.kind = c2.kind AND m1.available = true AND m2.available = true RETURN c1.label AS label, c1.kind AS kind, m1.recovered_count AS a_recovered, m2.recovered_count AS b_recovered, m1.combined_only AS a_combined_only, m2.combined_only AS b_combined_only ORDER BY kind, label SKIP $skip LIMIT $limit",
    params: ["a", "b", "metric", "skip", "limit"], note: "Candidates are matched by the effective blocked footprint of their actions, not by labels or IDs. Scenario fingerprints may differ." },
  compare_candidates: {
    title: "Match candidates of two saved analyses by blocked footprint",
    cypher: "MATCH (r1:AnalysisRun {id:$a})-[:EVALUATED]->(c1:AnalysisCandidate)-[:HAS_METRIC]->(m1:AnalysisMetric {key:$metric}) MATCH (r2:AnalysisRun {id:$b})-[:EVALUATED]->(c2:AnalysisCandidate)-[:HAS_METRIC]->(m2:AnalysisMetric {key:$metric}) WHERE r1.status = 'verified' AND r2.status = 'verified' AND r1.dataset_version = r2.dataset_version AND r1.territory_id = r2.territory_id AND r1.algorithm_version = r2.algorithm_version AND r1.schema_version = r2.schema_version AND c1.signature = c2.signature AND c1.kind = c2.kind RETURN c1.id AS a_candidate, c2.id AS b_candidate, c1.label AS a_label, c2.label AS b_label, c1.kind AS kind, m1.available AS a_available, m2.available AS b_available, m1.recovered_count AS a_recovered, m2.recovered_count AS b_recovered, m1.joint_extra AS a_joint_extra, m2.joint_extra AS b_joint_extra, m1.combined_only AS a_combined_only, m2.combined_only AS b_combined_only, m1.both_increment AS a_both, m2.both_increment AS b_both, m1.membership_status AS a_membership, m2.membership_status AS b_membership ORDER BY kind, a_label, a_candidate SKIP $skip LIMIT $limit",
    params: ["a", "b", "metric", "skip", "limit"], note: "Candidates are matched by the effective blocked footprint of their actions (never by label or ID). Same territory, dataset version, algorithm and schema are required. Unavailable measures are returned as unavailable, not as zero." },
  runs: {
    title: "Saved analyses",
    cypher: "MATCH (r:AnalysisRun) RETURN r.id AS id, r.status AS status, r.territory_id AS territory, r.dataset_version AS dataset_version, r.scenario_fingerprint AS scenario_fingerprint, r.metric AS metric, r.tested AS tested, r.eligible AS eligible, r.created_at AS created_at, r.seq AS seq ORDER BY seq, id",
    params: [], note: "Analysis history, not live scenario state." },
};

// Same three shapes (assets with access and provenance, road nodes, census zones) for every membership relationship.
for (const rel of ["RECOVERS", "OVERLAPS", "LOSES"]) {
  const k = rel.toLowerCase(), head = "MATCH (c:AnalysisCandidate {id:$candidate, run_id:$run})-[:HAS_METRIC]->(m:AnalysisMetric {key:$metric})-[:" + rel + "]->";
  QUERIES[`count_${k}`] = { title: `Distinct ${rel} members`, cypher: head + "(t) RETURN count(DISTINCT t) AS distinct_members, count(t) AS relationships", params: ["run", "candidate", "metric"], note: "Native DISTINCT count compared with the engine count." };
  QUERIES[`members_${k}_assets`] = { title: `${rel} sites with access junctions and provenance`, cypher: head + "(a:Asset)-[:ACCESSES]->(j:Junction) OPTIONAL MATCH (a)-[:FROM_SOURCE]->(s:Source) RETURN DISTINCT a.id AS site, a.name AS name, j.id AS access_node, s.title AS source ORDER BY site, access_node SKIP $skip LIMIT $limit", params: ["run", "candidate", "metric", "skip", "limit"], note: "" };
  QUERIES[`members_${k}_nodes`] = { title: `${rel} road nodes`, cypher: head.replace("key:$metric", "key:'nodes'") + "(j:Junction) RETURN DISTINCT j.id AS node ORDER BY node SKIP $skip LIMIT $limit", params: ["run", "candidate", "skip", "limit"], note: "" };
  QUERIES[`members_${k}_zones`] = { title: `${rel} census zones`, cypher: head.replace("key:$metric", "key:'zones'") + "(z:CensusBlock) OPTIONAL MATCH (z)-[:FROM_SOURCE]->(s:Source) RETURN DISTINCT z.id AS zone, z.population AS population_context, s.title AS source ORDER BY zone SKIP $skip LIMIT $limit", params: ["run", "candidate", "skip", "limit"], note: "Whole-zone population is context, not people rescued." };
}
// Exact set algebra between the membership of two saved candidates, evaluated natively over their relationships to the SAME territorial nodes.
// ma / mb are AnalysisMetric IDs ("<run>|<candidate>|<metric>"), so both sides are run-scoped. Parts: common (A and B), only_a (A not B), only_b (B not A).
for (const rel of ["RECOVERS", "JOINT_ONLY", "OVERLAPS", "LOSES"]) {
  const k = rel.toLowerCase(), r = `[:${rel}]`;
  const part = {
    common: `MATCH (ma:AnalysisMetric {id:$ma})-${r}->(t)<-${r}-(mb:AnalysisMetric {id:$mb})`,
    only_a: `MATCH (mb:AnalysisMetric {id:$mb}) MATCH (ma:AnalysisMetric {id:$ma})-${r}->(t) WHERE NOT (mb)-${r}->(t)`,
    only_b: `MATCH (ma:AnalysisMetric {id:$ma}) MATCH (mb:AnalysisMetric {id:$mb})-${r}->(t) WHERE NOT (ma)-${r}->(t)`,
  };
  for (const [name, head] of Object.entries(part)) {
    const label = { common: "in both analyses", only_a: "only in analysis A", only_b: "only in analysis B" }[name];
    QUERIES[`cmp_${k}_${name}_count`] = { title: `Distinct ${rel} members ${label}`, cypher: head + " RETURN count(DISTINCT t) AS n", params: ["ma", "mb"], note: "Native set operation over the two saved memberships." };
    const tail = " ORDER BY id SKIP $skip LIMIT $limit", src = " OPTIONAL MATCH (t)-[:FROM_SOURCE]->(s:Source)";
    QUERIES[`cmp_${k}_${name}_assets`] = { title: `${rel} sites ${label}`, cypher: head.replace("(t)", "(t:Asset)") + src + " RETURN DISTINCT t.id AS id, t.name AS name, s.title AS source" + tail, params: ["ma", "mb", "skip", "limit"], note: "" };
    QUERIES[`cmp_${k}_${name}_nodes`] = { title: `${rel} road nodes ${label}`, cypher: head.replace("(t)", "(t:Junction)") + " RETURN DISTINCT t.id AS id" + tail, params: ["ma", "mb", "skip", "limit"], note: "" };
    QUERIES[`cmp_${k}_${name}_zones`] = { title: `${rel} census zones ${label}`, cypher: head.replace("(t)", "(t:CensusBlock)") + src + " RETURN DISTINCT t.id AS id, t.population AS population_context, s.title AS source" + tail, params: ["ma", "mb", "skip", "limit"], note: "Whole-zone population is context, not people rescued." };
  }
}
for (const rel of ["JOINT_ONLY","RECOVERS","LOSES","OVERLAPS"]) QUERIES["access_page_"+rel.toLowerCase()] = { title:"Access links and sources for displayed members", cypher:"MATCH (c:AnalysisCandidate {id:$candidate,run_id:$run})-[:HAS_METRIC]->(m:AnalysisMetric {key:$metric})-[:"+rel+"]->(a:Asset)-[:ACCESSES]->(j:Junction) WHERE a.id IN $members OPTIONAL MATCH (a)-[:FROM_SOURCE]->(s:Source) RETURN DISTINCT a.id AS site,j.id AS access_node,s.title AS source ORDER BY site,access_node",params:["run","candidate","metric","members"],note:"Exact members of the displayed page, including multiple access links." };
const validators = {
  run: (v) => typeof v === "string" && /^[a-z]{2}_[0-9a-f]{14}$/.test(v), a: (v) => typeof v === "string" && /^(an|rc|ic)_[0-9a-f]{14}$/.test(v), b: (v) => typeof v === "string" && /^(an|rc|ic)_[0-9a-f]{14}$/.test(v),
  members: (v) => Array.isArray(v) && v.length <= 10 && v.every(id=>typeof id==="string" && id.length<=256),
  removed: (v) => Array.isArray(v) && v.length >= 1 && v.length <= 2 && v.every((id) => typeof id === "string" && id.length < 100),
  candidate: (v) => typeof v === "string" && /^(rc|ic)_[0-9a-f]{14}$/.test(v), action: (v) => typeof v === "string" && v.length < 100,
  metric: (v) => METRIC_KEYS.includes(v), limit: (v) => Number.isInteger(v) && v >= 1 && v <= 200, skip: (v) => Number.isInteger(v) && v >= 0 && v <= 100000,
};
const metricId = /^an_[0-9a-f]{14}\|(rc|ic)_[0-9a-f]{14}\|[a-z]+$/;
validators.ma = (v) => typeof v === "string" && metricId.test(v) && METRIC_KEYS.includes(v.split("|")[2]);
validators.mb = validators.ma;
validators.a = (v) => typeof v === "string" && /^(an|rc|ic)_[0-9a-f]{14}$/.test(v);

// Executes one named query. Returns the exact cypher, parameters, rows, duration and the executed flag.
export function runQuery(q, name, params = {}, now = () => performance.now()) {
  const def = Object.hasOwn(QUERIES, name) ? QUERIES[name] : null;
  if (!def) return { error: "Unknown ledger query." };
  const bound = {};
  for (const key of def.params) {
    const value = params[key] ?? (key === "limit" ? PAGE : key === "skip" ? 0 : undefined);
    if (!validators[key]?.(value)) return { error: `Invalid or missing parameter: ${key}` };
    bound[key] = value;
  }
  const started = now();
  if (name.startsWith("cmp_")) { // both sides must be exact, complete and available; otherwise nothing is measured
    for (const id of [bound.ma, bound.mb]) {
      const state = q("MATCH (m:AnalysisMetric {id:$id}) RETURN m.membership_status AS status, m.available AS available", { id })[0];
      if (state?.status !== "complete" || !state.available) return { query: name, title: def.title, cypher: def.cypher, params: bound, rows: [], row_count: 0, elapsed_ms: Math.round(now() - started), executed: false, status: state?.status ?? "unknown", note: "Exact membership of both analyses is required; this is not a measured zero." };
    }
  }
  const membershipRead = /^(joint_only_|count_|members_|shared_|access_page_)/.test(name);
  if (membershipRead) {
    const candidates = bound.candidate ? [bound.candidate] : [bound.a,bound.b];
    const measure = bound.metric ?? (name.endsWith("_nodes") ? "nodes" : name.endsWith("_zones") ? "zones" : null);
    for (const id of candidates) {
      const state = q("MATCH (c:AnalysisCandidate {id:$id,run_id:$run}) RETURN c.membership_status AS status",{id,run:bound.run})[0];
      if (state?.status !== "complete") return {query:name,title:def.title,cypher:def.cypher,params:bound,rows:[],row_count:0,elapsed_ms:Math.round(now()-started),executed:false,status:state?.status ?? "unknown_candidate",note:"Exact membership is not materialized; this is not a measured zero."};
      if (measure) { const m = q("MATCH (m:AnalysisMetric {candidate_id:$id,run_id:$run,key:$metric}) RETURN m.available AS available",{id,run:bound.run,metric:measure})[0]; if (!m?.available) return {query:name,title:def.title,cypher:def.cypher,params:bound,rows:[],row_count:0,elapsed_ms:Math.round(now()-started),executed:false,status:"unavailable",note:"Measure unavailable; not zero."}; }
    }
  }
  const rawRows = q(def.cypher, bound);
  const rows = ["candidate_metrics", "compare_runs", "compare_candidates"].includes(name) ? rawRows.map((r) => Object.fromEntries(Object.entries(r).map(([k,v]) => [k, v === -1 ? null : v]))) : rawRows;
  return { query: name, title: def.title, cypher: def.cypher, params: bound, rows, row_count: rows.length, elapsed_ms: Math.round(now() - started), executed: true, note: def.note };
}
export const exportQuery = (name, params) => ({ name, cypher: QUERIES[name].cypher, params });
export { sortedIds };

/* ---------- comparison of two saved analyses (R06) ---------- */
// Which membership relationships are comparable for a candidate kind: [view, relationship].
export const comparisonRelations = (kind) => kind === "interaction_pair" ? [["all", "LOSES"], ["joint", "JOINT_ONLY"]] : kind === "restoration_pair" ? [["all", "RECOVERS"], ["joint", "JOINT_ONLY"]] : [["all", "RECOVERS"]];
const metricIdOf = (run, candidate, metric) => `${run}|${candidate}|${metric}`;

/**
 * Exact set comparison of one matched candidate pair: native distinct counts of "in both", "only in A", "only in B",
 * validated against each analysis's own native distinct total (common + only_a == total_a and common + only_b == total_b).
 * Both memberships must already be materialized (status complete). Never touches live scenario state.
 */
export function compareMembership(q, { run_a, run_b, cand_a, cand_b, metric, kind }) {
  const ma = metricIdOf(run_a, cand_a, metric), mb = metricIdOf(run_b, cand_b, metric), queries = [], relations = [];
  const one = (name, params) => { const r = runQuery(q, name, params); queries.push({ name, title: r.title, cypher: r.cypher, params: r.params, row_count: r.row_count, executed: r.executed !== false, status: r.status ?? null }); return r; };
  let executed = true;
  for (const [view, rel] of comparisonRelations(kind)) {
    const k = rel.toLowerCase(), n = (part) => { const r = one(`cmp_${k}_${part}_count`, { ma, mb }); executed &&= r.executed !== false && !r.error; return r.rows?.[0]?.n ?? null; };
    const total = (run, candidate) => { const r = one(rel === "JOINT_ONLY" ? "joint_only_total" : `count_${k}`, { run, candidate, metric }); executed &&= r.executed !== false && !r.error; return r.rows?.[0]?.distinct_members ?? null; };
    const common = n("common"), only_a = n("only_a"), only_b = n("only_b"), total_a = total(run_a, cand_a), total_b = total(run_b, cand_b);
    const validated = [common, only_a, only_b, total_a, total_b].every(Number.isInteger) && common + only_a === total_a && common + only_b === total_b;
    relations.push({ view, relationship: rel, total_a, total_b, common, only_a, only_b, validated });
  }
  return { executed, validated: executed && relations.every((r) => r.validated), relations, queries };
}
const MEMBER_TARGET = (metric) => (metric === "nodes" ? "nodes" : metric === "zones" ? "zones" : "assets");
export function compareMembers(q, { run_a, run_b, cand_a, cand_b, metric, relationship, part, skip = 0, limit = 10 }) {
  if (!["RECOVERS", "JOINT_ONLY", "OVERLAPS", "LOSES"].includes(relationship) || !["common", "only_a", "only_b"].includes(part)) return { error: "Invalid comparison part." };
  return runQuery(q, `cmp_${relationship.toLowerCase()}_${part}_${MEMBER_TARGET(metric)}`, { ma: metricIdOf(run_a, cand_a, metric), mb: metricIdOf(run_b, cand_b, metric), skip, limit });
}
