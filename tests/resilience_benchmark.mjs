// Reproducible benchmark of the resilience analysis on the real app + real bundled Relate WASM (Node, one process per run).
// Usage: node tests/resilience_benchmark.mjs [--reps=3] [--out=reports/resilience_benchmark.json]
// Every shipped preset runs unchanged; one two-action authored scenario per territory is added (definition and checksum are recorded).
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import { execSync } from "node:child_process";
import { bootApp, readTerritory } from "./harness.mjs";

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) ?? `--${k}=${d}`).split("=")[1];
const REPS = Number(arg("reps", 3)), OUT = arg("out", "reports/resilience_benchmark.json");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const range = (xs) => ({ median: median(xs), min: Math.min(...xs), max: Math.max(...xs), n: xs.length });
const METRICS = ["nodes", "buildings", "services", "responders", "healthcare", "food", "fuel", "zones"];
const ONLY = arg("territory", "");
const TERRITORIES = ONLY ? [ONLY] : ["paradise", "villasimius", "monterosso"];
// The app picks its territory once per process, so the driver runs one child process per territory and merges the reports.
if (!ONLY) {
  const parts = [];
  for (const t of TERRITORIES) {
    const part = OUT.replace(/\.json$/, `.${t}.json`);
    execSync(`node tests/resilience_benchmark.mjs --reps=${REPS} --territory=${t} --out=${part}`, { stdio: "inherit" }); parts.push(JSON.parse(await readFile(part)));
  }
  const merged = { ...parts[0], command: `node tests/resilience_benchmark.mjs --reps=${REPS}`, data_checksums_sha256: Object.assign({}, ...parts.map((x) => x.data_checksums_sha256)),
    combined_only_found: parts.flatMap((x) => x.combined_only_found), results: parts.flatMap((x) => x.results) };
  await writeFile(OUT, JSON.stringify(merged, null, 1)); console.log(`Merged benchmark: ${merged.results.length} scenarios, ${merged.combined_only_found.length} combined-only findings`);
  process.exit(0);
}
const AUTHORED = { // two fixed fires per territory: offsets from the manifest centre (documented, deterministic)
  paradise: [[0.0, -0.012], [0.006, 0.006]], villasimius: [[0.0, -0.01], [0.004, 0.008]], monterosso: [[0.0, -0.004], [0.002, 0.004]],
};
const results = [], combinedOnlyFound = [];
const commit = execSync("git rev-parse HEAD").toString().trim(), cpus = os.cpus();
const checksums = {};
for (const t of TERRITORIES) {
  const dir = `web/data/territories/${t}/`, manifest = await readTerritory(t, "manifest.json");
  checksums[t] = Object.fromEntries(await Promise.all(Object.values(manifest.files).filter((f) => typeof f === "string").map(async (f) => [f, sha(await readFile(dir + f))])));
  const app = await bootApp(t);
  const scenarios = app.scenarios.filter((s) => s.type !== "blank");
  const jobs = scenarios.map((s) => ({ kind: "preset", id: s.id, load: () => app.loadScenario(s) }));
  const [[dLat, dLon], [dLat2, dLon2]] = AUTHORED[t], [cLat, cLon] = manifest.center;
  const authored = [{ lat: cLat + dLat, lon: cLon + dLon, r: 350 }, { lat: cLat + dLat2, lon: cLon + dLon2, r: 350 }];
  jobs.push({ kind: "authored", id: "authored-two-fires", definition: authored, checksum: sha(JSON.stringify(authored)), load: () => { app.loadScenario(app.scenarios.find((s) => s.type === "blank")); for (const a of authored) app.addHazard("fire", app.nearestTo(a.lat, a.lon), a.r); } });
  for (const job of jobs) {
    const runs = [];
    for (let rep = 0; rep < REPS; rep++) {
      job.load();
      await new Promise((r) => setTimeout(r, 0));
      const t0 = performance.now(), run = await app.runResilience({ metric: "buildings" }), wall = performance.now() - t0;
      if (run.status !== "complete" || run.error || run.ledger?.status !== "verified") throw Error(`Benchmark ${t}/${job.id} failed: ${JSON.stringify(run.error ?? run.status ?? run.ledger)}`);
      runs.push({ run, wall });
    }
    const first = runs[0];
    if (!first.run) { results.push({ territory: t, kind: job.kind, scenario: job.id, status: first.status, note: "no analysable obstacle pair" }); continue; }
    const r = first.run, cov = r.coverage, icov = r.interaction_coverage;
    const best = (kind, metric) => { const c = app.RI.rankCandidates(r.candidates, metric, { actionCount: kind })[0]; return c ? { ids: c.action_ids, ...c.metrics[metric] } : null; };
    const perMetric = {};
    for (const m of METRICS) {
      const inter = app.RI.rankInteractions({ pairs: r.pairs }, m)[0], b2 = best(2, m), b1 = best(1, m);
      perMetric[m] = { single_best_recovered: b1?.recovered_count ?? null, pair_best_recovered: b2?.recovered_count ?? null, pair_best_joint_extra: b2?.joint_extra ?? null, pair_best_overlap: b2?.overlap_count ?? null,
        max_combined_only: inter?.metrics[m]?.available === false ? null : inter?.metrics[m]?.combined_only ?? null, available: b1?.available !== false };
      if ((perMetric[m].max_combined_only ?? 0) > 0) combinedOnlyFound.push({ territory: t, scenario: job.id, kind: job.kind, metric: m, combined_only: perMetric[m].max_combined_only, pair: inter.action_ids });
    }
    const perf = runs.map((x) => x.run.performance);
    results.push({ territory: t, kind: job.kind, scenario: job.id, ...(job.definition ? { authored_definition: job.definition, authored_checksum: job.checksum } : {}), status: r.status,
      active_actions: cov.eligible_actions, tested_singles: cov.tested_singles, eligible_pairs: cov.eligible_pairs, tested_pairs: cov.tested_pairs, exhaustive: cov.exhaustive, interaction_tested_pairs: icov.tested_pairs,
      ledger: r.ledger.status, ledger_writes: perf[0].ledger_writes, variants_computed: perf[0].variants_computed, cache_hits: perf[0].cache_hits,
      total_ms: range(perf.map((p) => p.total_ms)), analysis_ms: range(perf.map((p) => p.analysis_ms)), ledger_ms: range(perf.map((p) => p.ledger_ms)), variant_ms: range(perf.map((p) => p.variants.median_ms ?? 0)),
      variant_p95_ms: perf[0].variants.p95_ms ?? "n/a (<20 measurements)", sampled_heap_mb: Math.max(...perf.map((p) => p.peak_heap_mb ?? 0)), per_metric: perMetric });
    process.stdout.write(`${t}/${job.id}: ${r.status} actions=${cov.eligible_actions} variants=${perf[0].variants_computed} total median ${range(perf.map((p) => p.total_ms)).median} ms\n`);
  }
}
const report = { generated: new Date().toISOString(), commit, command: `node tests/resilience_benchmark.mjs --reps=${REPS}`, repetitions: REPS,
  environment: { node: process.version, os: `${os.type()} ${os.release()}`, cpu: cpus[0]?.model, cores: cpus.length, ram_gb: Math.round(os.totalmem() / 2 ** 30), runtime: "Node harness, real web/app.js and bundled Relate WASM, DOM stubbed" },
  data_checksums_sha256: checksums, p95_rule: "p95 is reported only with at least 20 measurements", combined_only_found: combinedOnlyFound, results };
await writeFile(OUT, JSON.stringify(report, null, 1));
console.log(`Benchmark written to ${OUT}: ${results.length} scenarios, ${combinedOnlyFound.length} combined-only findings`);
