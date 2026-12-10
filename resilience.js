// Resilience intelligence: pure set algebra, enumeration, ordering and validation.
// This module has no DOM, Relate or routing dependency. The application (or a test) supplies an `engine`:
//   engine.actions                      active blocking actions [{id, label, kind, size}] (any order)
//   engine.evaluate(removedIds)         -> { sets: {metric: Set|null}, reasons: {metric: string|null}, ms }
//                                          loss sets of the live scenario with the listed actions removed
//   engine.isCurrent()                  -> false once the scope is stale or the job was cancelled
//   engine.yieldToHost()                -> Promise (lets the UI breathe between variants)
// Loss sets are exact: they hold every affected stable ID. Display samples never feed these functions.
// Direct reachability is computed by the engine (JavaScript on the original directed topology); nothing here
// is presented as a Cypher algorithm. Relate stores and queries the results (see resilience-store.js).

export const ALGORITHM_VERSION = "resilience-set-algebra-1";
export const ANALYSIS_SCHEMA_VERSION = 1;
export const METRIC_KEYS = ["nodes", "buildings", "services", "responders", "healthcare", "food", "fuel", "zones"];
export const LIMITS = Object.freeze({ exhaustiveActions: 12, singleLimit: 20, pairSubsetLimit: 12, zeroQuota: 4 });

export class AnalysisError extends Error {
  constructor(code, message, detail) { super(message); this.name = "AnalysisError"; this.code = code; this.detail = detail; }
}

/* ---------- canonical identity ---------- */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}
// cyrb53: small, fast, deterministic 53-bit hash. Identity only, not security.
export function hash53(text, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}
export const fingerprint = (value) => hash53(canonicalJson(value));
const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const sortedIds = (ids) => [...ids].sort(compareIds);
export const actionSetKey = (ids) => sortedIds(ids).join("|");

// Immutable context of one computation. `hazards` carries the exact normalised definitions (and blocked element IDs).
export function makeScope({ territory_id, dataset_version, scenario_revision = 0, hazards, parameters = {} }) {
  const canonical = { territory_id, dataset_version, analysis_schema_version: ANALYSIS_SCHEMA_VERSION, algorithm_version: ALGORITHM_VERSION,
    hazards: [...hazards].sort((a, b) => compareIds(a.id, b.id)), parameters };
  return Object.freeze({ territory_id, dataset_version, scenario_revision, analysis_schema_version: ANALYSIS_SCHEMA_VERSION,
    algorithm_version: ALGORITHM_VERSION, scenario_fingerprint: fingerprint(canonical), hazard_ids: Object.freeze(canonical.hazards.map((h) => h.id)), parameters });
}
export const candidateId = (scope, mode, actionIds) => (mode === "interaction" ? "ic_" : "rc_") + hash53(scope.scenario_fingerprint + "|" + mode + "|" + actionSetKey(actionIds));
export const analysisId = (scope, type, metric, extra = "") => "an_" + hash53(scope.scenario_fingerprint + "|" + type + "|" + metric + "|" + extra);

/* ---------- exact set algebra ---------- */
export function minus(a, b) { const r = new Set(); for (const x of a) if (!b.has(x)) r.add(x); return r; }
export function intersect(a, b) { const [s, l] = a.size <= b.size ? [a, b] : [b, a]; const r = new Set(); for (const x of s) if (l.has(x)) r.add(x); return r; }
export function union(a, b) { const r = new Set(a); for (const x of b) r.add(x); return r; }
export function isSubset(a, b) { for (const x of a) if (!b.has(x)) return false; return true; }
export const sameSet = (a, b) => a.size === b.size && isSubset(a, b);

/* ---------- variants of the live scenario ---------- */
// Caches L(C \ R) by canonical removed-action set. Bounded by total stored elements; the full scenario entry is pinned.
export class VariantCache {
  constructor(engine, { maxElements = 4_000_000 } = {}) {
    this.engine = engine; this.maxElements = maxElements; this.map = new Map(); this.elements = 0;
    this.stats = { computed: 0, hits: 0, evicted: 0, ms: [] };
  }
  get(removedIds) {
    const key = actionSetKey(removedIds), hit = this.map.get(key);
    if (hit) { this.stats.hits++; this.map.delete(key); this.map.set(key, hit); return hit; }
    const known = new Set(this.engine.actions.map(({ id }) => id));
    for (const id of removedIds) if (!known.has(id)) throw new AnalysisError("unknown_action", "Unknown or inactive action: " + id);
    const raw = this.engine.evaluate(sortedIds(removedIds));
    const entry = { key, removed: sortedIds(removedIds), sets: raw.sets, reasons: raw.reasons ?? {}, ms: raw.ms ?? 0, size: 0 };
    for (const set of Object.values(entry.sets)) if (set) entry.size += set.size;
    this.map.set(key, entry); this.elements += entry.size; this.stats.computed++; this.stats.ms.push(entry.ms);
    for (const [k, v] of this.map) {
      if (this.elements <= this.maxElements) break;
      if (k === "" || k === key) continue;
      this.map.delete(k); this.elements -= v.size; this.stats.evicted++;
    }
    return entry;
  }
  release() { const keep = this.map.get(""); this.map.clear(); this.elements = 0; if (keep) { this.map.set("", keep); this.elements = keep.size; } }
}
export function summarizeTimes(values) {
  if (!values.length) return { n: 0, median_ms: null, min_ms: null, max_ms: null, p95_ms: null };
  const s = [...values].sort((a, b) => a - b), at = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, median_ms: at(.5), min_ms: s[0], max_ms: s.at(-1), p95_ms: s.length >= 20 ? at(.95) : null };
}

/* ---------- candidate universe ---------- */
export function pairsOf(ids) {
  const s = sortedIds(ids), out = [];
  for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) out.push([s[i], s[j]]);
  return out;
}
// Singles to test. <=12 active actions: all. Otherwise at most 20, largest blocked footprint first (segments + junctions), then stable ID.
export function selectSingles(actions, limits = LIMITS) {
  const n = actions.length, byId = [...actions].sort((a, b) => compareIds(a.id, b.id));
  if (n <= limits.exhaustiveActions) return { ids: byId.map(({ id }) => id), rule: "all " + n + " active actions", exhaustive: true };
  const ranked = [...actions].sort((a, b) => (b.size ?? 0) - (a.size ?? 0) || compareIds(a.id, b.id)).slice(0, limits.singleLimit);
  return { ids: sortedIds(ranked.map(({ id }) => id)), exhaustive: false,
    rule: `${Math.min(limits.singleLimit, n)} of ${n} active actions: largest blocked footprint first, then stable ID` };
}
// Pair subset: all actions when <=12; otherwise up to 12 of the tested singles. Highest recovery for the chosen metric
// fills the list, but up to 4 zero-recovery singles are always kept: overlapping obstacles may only help together.
export function selectPairSubset(singleRows, metric, limits = LIMITS) {
  if (singleRows.length <= limits.exhaustiveActions) return { ids: sortedIds(singleRows.map((r) => r.id)), rule: "all tested actions" };
  const ranked = [...singleRows].sort((a, b) => (b.counts[metric] ?? -1) - (a.counts[metric] ?? -1) || compareIds(a.id, b.id));
  const zeros = ranked.filter((r) => r.counts[metric] === 0 || r.counts[metric] == null), positive = ranked.filter((r) => r.counts[metric] > 0);
  const zeroQuota = Math.min(limits.zeroQuota, zeros.length), picked = positive.slice(0, limits.pairSubsetLimit - zeroQuota);
  const fill = zeros.slice(0, limits.pairSubsetLimit - picked.length);
  return { ids: sortedIds([...picked, ...fill].map((r) => r.id)),
    rule: `${picked.length} highest-recovery singles for the selected metric plus ${fill.length} zero-recovery single(s) by stable ID` };
}

/* ---------- ordering ---------- */
const nullLast = (v) => (v == null ? -Infinity : v);
export function rankCandidates(candidates, metric, { actionCount, by = "recovered_count" } = {}) {
  const rows = candidates.filter((c) => actionCount == null || c.action_ids.length === actionCount);
  const value = (c) => c.metrics[metric]?.available === false ? null : c.metrics[metric]?.[by] ?? null;
  return [...rows].sort((a, b) => nullLast(value(b)) - nullLast(value(a))
    || (by === "combined_only" ? nullLast(b.metrics[metric]?.both_increment) - nullLast(a.metrics[metric]?.both_increment) : 0)
    || a.action_ids.length - b.action_ids.length || compareIds(actionSetKey(a.action_ids), actionSetKey(b.action_ids)));
}

/* ---------- shared preparation ---------- */
function prepare(engine, cache, signal) {
  const actions = [...engine.actions].sort((a, b) => compareIds(a.id, b.id));
  const ids = new Set(actions.map(({ id }) => id));
  if (ids.size !== actions.length) throw new AnalysisError("duplicate_action", "Duplicate action IDs");
  const current = cache.get([]);
  return { actions, current, signal };
}
const stale = (engine, signal) => signal?.aborted || !engine.isCurrent();
async function step(engine, signal) { await engine.yieldToHost(); return !stale(engine, signal); }
const countOf = (set) => (set ? set.size : null);
const unavailable = (reason) => ({ available: false, reason: reason ?? "Source or target layer not available", recovered_count: null, remaining_loss_count: null, joint_extra: null, overlap_count: null });
const currentCounts = (entry) => Object.fromEntries(METRIC_KEYS.map((m) => [m, countOf(entry.sets[m])]));

function monotone(removedEntry, current, metric, label) {
  const a = removedEntry.sets[metric], c = current.sets[metric];
  if (!a || !c) return;
  const extra = minus(a, c);
  if (extra.size) throw new AnalysisError("monotonicity_violation", `Removing ${label} created ${extra.size} new ${metric} losses; hard-closure semantics are violated`, { metric, ids: sortedIds(extra).slice(0, 10) });
}

/* ---------- Analysis A: restoration comparison ---------- */
// Returns { cancelled:true } if the scope changed or the job was aborted. Never returns a partial result.
export async function analyzeRestorations(engine, { scope, metric = "buildings", actionIds, signal, cache = new VariantCache(engine), onProgress, singlesOnly = false } = {}) {
  if (!METRIC_KEYS.includes(metric)) throw new AnalysisError("bad_metric", "Unknown metric");
  const started = performance.now(), { actions, current } = prepare(engine, cache, signal), n = actions.length;
  const base = { analysis_id: analysisId(scope, "restoration", "all", actionIds ? actionSetKey(actionIds) : ""), scope, type: "restoration", metric, algorithm_version: ALGORITHM_VERSION,
    baseline_loss_counts: Object.fromEntries(METRIC_KEYS.map((m) => [m, current.sets[m] ? 0 : null])), current_loss_counts: currentCounts(current), warnings: [] };
  if (n === 0) return { ...base, status: "empty", coverage: { eligible_actions: 0, tested_singles: 0, eligible_pairs: 0, tested_pairs: 0, selection_rule: "no active actions", exhaustive: true }, candidates: [] };
  const detail = new Map(), candidates = [];
  const selectedSingles = selectSingles(actions);
  const known = new Set(actions.map(({ id }) => id));
  const singleIds = actionIds ? sortedIds([...new Set(actionIds)]) : selectedSingles.ids;
  if (singleIds.length > LIMITS.singleLimit || singleIds.some((id) => !known.has(id))) throw new AnalysisError("bad_subset", "Unknown or excessive active action subset.");
  const gain = (entry, m) => (current.sets[m] && entry.sets[m] ? minus(current.sets[m], entry.sets[m]) : null);
  const singleRows = [], singleGain = new Map();
  const total = singleIds.length + (singlesOnly || n < 2 ? 0 : 1);
  let done = 0;
  for (const id of singleIds) {
    if (!(await step(engine, signal))) return { cancelled: true };
    const entry = cache.get([id]), label = actions.find((a) => a.id === id).label;
    const metrics = {}, gained = {};
    for (const m of METRIC_KEYS) {
      if (!current.sets[m]) { metrics[m] = unavailable(current.reasons[m]); continue; }
      monotone(entry, current, m, label);
      const g = gain(entry, m); gained[m] = g;
      metrics[m] = { available: true, reason: null, recovered_count: g.size, remaining_loss_count: entry.sets[m].size, joint_extra: null, overlap_count: null };
    }
    singleGain.set(id, gained);
    const cid = candidateId(scope, "restoration", [id]);
    candidates.push({ candidate_id: cid, action_ids: [id], kind: "single", metrics, elapsed_ms: entry.ms, evidence_id: cid });
    detail.set(cid, { kind: "single", action_ids: [id], gained, remaining: Object.fromEntries(METRIC_KEYS.map((m) => [m, entry.sets[m]])) });
    singleRows.push({ id, counts: Object.fromEntries(METRIC_KEYS.map((m) => [m, metrics[m].recovered_count])) });
    onProgress?.({ phase: "singles", done: ++done, total });
  }
  let pairIds = [], pairRule = "pairs unavailable: fewer than two active actions", testedPairs = 0;
  if (!singlesOnly && n >= 2) {
    const subset = actionIds ? { ids: sortedIds([...new Set(actionIds)]), rule: "user-selected subset" } : selectPairSubset(singleRows, metric);
    for (const id of subset.ids) if (!known.has(id) || !singleGain.has(id)) throw new AnalysisError("bad_pair_subset", "Pair subset must be among the tested actions: " + id);
    if (subset.ids.length > LIMITS.pairSubsetLimit) throw new AnalysisError("bad_pair_subset", `At most ${LIMITS.pairSubsetLimit} actions can be paired`);
    pairIds = subset.ids; pairRule = subset.rule;
    for (const [a, b] of pairsOf(pairIds)) {
      if (!(await step(engine, signal))) return { cancelled: true };
      const entry = cache.get([a, b]), label = a + " + " + b, metrics = {}, gained = {}, joint = {}, over = {};
      for (const m of METRIC_KEYS) {
        if (!current.sets[m]) { metrics[m] = unavailable(current.reasons[m]); continue; }
        monotone(entry, current, m, label);
        const gAB = gain(entry, m), gA = singleGain.get(a)[m], gB = singleGain.get(b)[m], U = union(gA, gB);
        if (!isSubset(U, gAB)) throw new AnalysisError("recovery_not_superset", `Union of individual recoveries is not contained in the pair recovery (${m}, ${label})`);
        const J = minus(gAB, U), O = intersect(gA, gB);
        gained[m] = gAB; joint[m] = J; over[m] = O;
        metrics[m] = { available: true, reason: null, recovered_count: gAB.size, remaining_loss_count: entry.sets[m].size, joint_extra: J.size, overlap_count: O.size,
          relation: J.size > 0 ? "complementary" : O.size > 0 ? "overlapping" : "additive", also_by_single: sameSet(gAB, gA) || sameSet(gAB, gB) };
      }
      const cid = candidateId(scope, "restoration", [a, b]);
      candidates.push({ candidate_id: cid, action_ids: [a, b], kind: "pair", metrics, elapsed_ms: entry.ms, evidence_id: cid });
      detail.set(cid, { kind: "pair", action_ids: [a, b], gained, joint, overlap: over, remaining: Object.fromEntries(METRIC_KEYS.map((m) => [m, entry.sets[m]])) });
      testedPairs++;
      onProgress?.({ phase: "pairs", done: testedPairs, total: pairIds.length * (pairIds.length - 1) / 2 });
    }
  }
  if (stale(engine, signal)) return { cancelled: true };
  const result = { ...base, status: "complete", metric,
    coverage: { eligible_actions: n, tested_singles: singleIds.length, eligible_pairs: singlesOnly ? 0 : n * (n - 1) / 2, tested_pairs: testedPairs,
      selection_rule: (actionIds ? "user-selected " + singleIds.length + " of " + n + " actions" : selectedSingles.rule) + (pairIds.length ? "; pairs: " + pairRule : ""), pair_action_ids: pairIds,
      exhaustive: singleIds.length === n && (singlesOnly || testedPairs === n * (n - 1) / 2) },
    candidates, total_ms: Math.round(performance.now() - started) };
  if (!result.coverage.exhaustive) result.warnings.push(singlesOnly ? `Tested ${singleIds.length} of ${n} single actions; not exhaustive.` : `Tested ${testedPairs} of ${result.coverage.eligible_pairs} pairs; not exhaustive. No global optimum is claimed.`);
  Object.defineProperty(result, "detail", { value: detail, enumerable: false });
  Object.defineProperty(result, "cache", { value: cache, enumerable: false });
  return result;
}

/* ---------- Analysis B: combined disruptions ---------- */
// For each pair (A,B): background K = C \ {A,B} (the other actions stay active). L0=L(K), LA=L(K+A), LB=L(K+B), LAB=L(C).
export async function analyzeInteractions(engine, { scope, metric = "buildings", actionIds, signal, cache = new VariantCache(engine), onProgress } = {}) {
  if (!METRIC_KEYS.includes(metric)) throw new AnalysisError("bad_metric", "Unknown metric");
  const started = performance.now(), { actions, current } = prepare(engine, cache, signal), n = actions.length;
  const base = { analysis_id: analysisId(scope, "interaction", "all", actionIds ? actionSetKey(actionIds) : ""), scope, type: "interaction", metric, algorithm_version: ALGORITHM_VERSION,
    background_policy: "other_active_actions_fixed", warnings: [] };
  if (n < 2) return { ...base, status: n === 0 ? "empty" : "unavailable", coverage: { eligible_actions: n, tested_singles: 0, eligible_pairs: 0, tested_pairs: 0, selection_rule: "at least two active actions are needed", exhaustive: true }, pairs: [] };
  const known = new Set(actions.map(({ id }) => id));
  const selectedSingles = selectSingles(actions);
  let subsetIds, rule;
  if (actionIds) { subsetIds = sortedIds([...new Set(actionIds)]); rule = "user-selected subset"; }
  else if (selectedSingles.exhaustive) { subsetIds = selectedSingles.ids; rule = "all tested actions"; }
  else {
    // Same declared shortlist as the restoration analysis: needs the single recoveries for the selected metric.
    const rows = [];
    for (const id of selectedSingles.ids) {
      if (!(await step(engine, signal))) return { cancelled: true };
      const entry = cache.get([id]);
      rows.push({ id, counts: { [metric]: current.sets[metric] && entry.sets[metric] ? minus(current.sets[metric], entry.sets[metric]).size : null } });
    }
    ({ ids: subsetIds, rule } = selectPairSubset(rows, metric));
  }
  for (const id of subsetIds) if (!known.has(id)) throw new AnalysisError("bad_pair_subset", "Unknown or inactive action: " + id);
  if (subsetIds.length > LIMITS.pairSubsetLimit) throw new AnalysisError("bad_pair_subset", `At most ${LIMITS.pairSubsetLimit} actions can be paired`);
  const pairs = [], detail = new Map(), all = pairsOf(subsetIds);
  let done = 0;
  for (const [a, b] of all) {
    if (!(await step(engine, signal))) return { cancelled: true };
    const L0 = cache.get([a, b]), LA = cache.get([b]) /* K + A: B removed */, LB = cache.get([a]) /* K + B: A removed */, LAB = current;
    const metrics = {}, sets = {};
    for (const m of METRIC_KEYS) {
      if (!LAB.sets[m]) { metrics[m] = { available: false, reason: LAB.reasons[m] ?? "Source or target layer not available", background_loss: null, a_increment: null, b_increment: null, both_increment: null, combined_only: null, overlap: null }; continue; }
      const DA = minus(LA.sets[m], L0.sets[m]), DB = minus(LB.sets[m], L0.sets[m]), DAB = minus(LAB.sets[m], L0.sets[m]);
      if (!isSubset(L0.sets[m], LA.sets[m]) || !isSubset(L0.sets[m], LB.sets[m]) || !isSubset(L0.sets[m], LAB.sets[m])) throw new AnalysisError("monotonicity_violation", `Background loss is not contained in K+A (${m})`);
      if (!isSubset(DA, DAB) || !isSubset(DB, DAB)) throw new AnalysisError("interaction_not_superset", `Individual increments are not contained in the joint increment (${m}, ${a} + ${b})`);
      const S = minus(DAB, union(DA, DB)), O = intersect(DA, DB);
      sets[m] = { background: L0.sets[m], a: DA, b: DB, both: DAB, combined_only: S, overlap: O };
      metrics[m] = { available: true, reason: null, background_loss: L0.sets[m].size, a_increment: DA.size, b_increment: DB.size, both_increment: DAB.size, combined_only: S.size, overlap: O.size };
    }
    const cid = candidateId(scope, "interaction", [a, b]);
    pairs.push({ candidate_id: cid, action_ids: [a, b], kind: "interaction", metrics, evidence_id: cid });
    detail.set(cid, { kind: "interaction", action_ids: [a, b], sets });
    onProgress?.({ phase: "pairs", done: ++done, total: all.length });
  }
  if (stale(engine, signal)) return { cancelled: true };
  const eligiblePairs = n * (n - 1) / 2;
  const result = { ...base, status: "complete", coverage: { eligible_actions: n, tested_singles: subsetIds.length, eligible_pairs: eligiblePairs, tested_pairs: pairs.length,
    selection_rule: rule, pair_action_ids: subsetIds, exhaustive: pairs.length === eligiblePairs },
    pairs, total_ms: Math.round(performance.now() - started) };
  if (!result.coverage.exhaustive) result.warnings.push(`Tested ${pairs.length} of ${eligiblePairs} pairs; not exhaustive.`);
  if (metric && pairs.length && pairs.every((p) => p.metrics[metric]?.available === true && p.metrics[metric]?.combined_only === 0)) result.warnings.push("No combined-only loss among the tested pairs for this metric.");
  Object.defineProperty(result, "detail", { value: detail, enumerable: false });
  Object.defineProperty(result, "cache", { value: cache, enumerable: false });
  return result;
}
export const rankInteractions = (result, metric) => rankCandidates(result.pairs, metric, { by: "combined_only" });

// Stable example site for a witness: first joint-only ID if any, otherwise the first recovered ID.
export function witnessSite(detailEntry, metric) {
  const j = detailEntry.joint?.[metric], g = detailEntry.gained?.[metric], c = detailEntry.sets?.[metric]?.combined_only;
  const pick = [c, j, g].find((s) => s && s.size);
  return pick ? sortedIds(pick)[0] : null;
}
