// Timing of the three new features on the real app and bundled Relate WASM (one process per territory for the dependency part).
// Usage: node tests/analysis_benchmark.mjs [--reps=7] [--out=reports/analysis_benchmark.json]
// Wall-clock milliseconds measured here, on this machine; no claim about other devices.
import { writeFile } from "node:fs/promises";
import os from "node:os";
import { execSync } from "node:child_process";
const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) ?? `--${k}=${d}`).split("=")[1];
const REPS = Number(arg("reps", 7)), OUT = arg("out", "reports/analysis_benchmark.json"), ONLY = arg("territory", "");
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const range = (xs) => ({ median: +median(xs).toFixed(2), min: +Math.min(...xs).toFixed(2), max: +Math.max(...xs).toFixed(2), n: xs.length });
const time = async (fn) => { const t = performance.now(); const r = await fn(); return [performance.now() - t, r]; };
if (!ONLY) {
  const parts = [];
  for (const t of ["paradise", "villasimius", "monterosso"]) {
    const part = OUT.replace(/\.json$/, `.${t}.json`);
    execSync(`node tests/analysis_benchmark.mjs --reps=${REPS} --territory=${t} --out=${part}`, { stdio: "inherit" });
    const fs = await import("node:fs");
    parts.push(JSON.parse(fs.readFileSync(part, "utf8"))); fs.unlinkSync(part); // per-territory files are temporary
  }
  const merged = { ...parts[0], command: `node tests/analysis_benchmark.mjs --reps=${REPS}`, comparison: parts.map((p) => p.comparison).filter(Boolean)[0] ?? null, dependencies: parts.flatMap((p) => p.dependencies) };
  await writeFile(OUT, JSON.stringify(merged, null, 1)); console.log("merged", OUT); process.exit(0);
}
const { bootApp, readTerritory } = await import("./harness.mjs");
const app = await bootApp(ONLY), manifest = await readTerritory(ONLY, "manifest.json");
const out = { territory: ONLY, commit: execSync("git rev-parse HEAD").toString().trim(), node: process.version, cpu: os.cpus()[0].model, cpus: os.cpus().length, reps: REPS, date_utc: new Date().toISOString(), dependencies: [] };
// Comparison of saved analyses: two real analyses of the same territory, then aggregate match, exact membership and member paging.
if (ONLY === "monterosso") {
  app.loadScenario(app.scenarios.find((s) => s.id === "combined-disruption")); await new Promise((r) => setTimeout(r, 0));
  const r1 = await app.runResilience({ metric: "buildings" });
  app.removeHazard(app.state.hazards[1].id); await new Promise((r) => setTimeout(r, 0));
  const r2 = await app.runResilience({ metric: "buildings" });
  const a = r1.analysis_id, b = r2.analysis_id, overview = [], cold = [], warm = [], page = [];
  for (let i = 0; i < REPS; i++) overview.push((await time(() => app.compareSavedAnalyses({ run_a: a, run_b: b, metric: "buildings" })))[0]);
  const m = (await app.compareSavedAnalyses({ run_a: a, run_b: b, metric: "buildings" })).matches[0];
  const pair = { run_a: a, run_b: b, metric: "buildings", candidate_a: m.a_candidate, candidate_b: m.b_candidate };
  cold.push((await time(() => app.compareSavedAnalyses(pair)))[0]); // first call also materialises both memberships
  for (let i = 0; i < REPS; i++) warm.push((await time(() => app.compareSavedAnalyses(pair)))[0]);
  for (let i = 0; i < REPS; i++) page.push((await time(() => app.compareSavedAnalyses({ ...pair, relationship: "RECOVERS", part: "only_b", page: 0 })))[0]);
  out.comparison = { scenario: "monterosso combined-disruption, run 1 (2 obstacles) vs run 2 (1 obstacle)", candidates_matched: 1, aggregate_match_ms: range(overview), first_membership_comparison_ms_including_materialisation: +cold[0].toFixed(2), membership_comparison_ms: range(warm), member_page_ms: range(page),
    analysis_run_ms: { run1: r1.performance.total_ms, run2: r2.performance.total_ms } };
}
// Shared dependencies: JS set logic and native re-check for every shipped scenario at its documented origin and at the territory centre.
for (const sc of app.scenarios.filter((s) => s.type !== "blank")) {
  app.loadScenario(sc);
  for (const o of [sc.origin, manifest.center].filter(Boolean)) {
    app.setOrigin(app.nearestTo(o[0], o[1]));
    const js = [], native = [];
    let info = null;
    for (let i = 0; i < REPS; i++) { js.push((await time(() => app.routeDependencyInfo()))[0]); native.push((await time(() => (info = app.routeDependencyInfo({ verify: true, fresh: true }))))[0]); }
    if (!info) continue;
    out.dependencies.push({ territory: ONLY, scenario: sc.id, routes: info.routes.length, rail: !!info.rail, proven_pairs: info.summary.proven_pairs, proven_rail: info.summary.proven_rail, hypotheses: info.summary.hypotheses, verified: info.native.verified, queries: info.native.queries.length,
      js_ms: range(js), js_plus_native_ms: range(native) });
  }
}
await writeFile(OUT, JSON.stringify(out, null, 1)); console.log(ONLY, "done", out.dependencies.length, "dependency cases");
process.exit(0);
