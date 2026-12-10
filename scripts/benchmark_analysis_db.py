#!/usr/bin/env python3
"""Timing of the native analysis database: open (read-only) and the recorded named queries. Wall-clock milliseconds on this machine.
Usage: python3 scripts/benchmark_analysis_db.py [--reps 5] [--out reports/analysis_db_benchmark.json]"""
import argparse, json, platform, statistics, time
from pathlib import Path
import relate
ROOT = Path(__file__).resolve().parents[1]
DIR = ROOT / "databases" / "analysis"
p = argparse.ArgumentParser(); p.add_argument("--reps", type=int, default=5); p.add_argument("--out", type=Path, default=ROOT / "reports" / "analysis_db_benchmark.json"); a = p.parse_args()
expected = json.loads((DIR / "wasm_expected.json").read_text(encoding="utf-8"))
index = json.loads((DIR / "index.json").read_text(encoding="utf-8"))
opens = []
for _ in range(a.reps):
    t = time.perf_counter(); db = relate.connect(str(DIR / index["file"]), read_only=True); opens.append((time.perf_counter() - t) * 1000); db.close()
per = {}
with relate.connect(str(DIR / index["file"]), read_only=True) as db:
    for item in expected["named"]:
        cypher = expected["query_definitions"][item["name"]]["cypher"]; ms = []
        for _ in range(a.reps):
            t = time.perf_counter(); n = len(list(db.execute(cypher, item["params"]))); ms.append((time.perf_counter() - t) * 1000)
        per.setdefault(item["name"], []).append(statistics.median(ms))
summary = {k: {"median_ms": round(statistics.median(v), 2), "max_ms": round(max(v), 2), "calls": len(v)} for k, v in sorted(per.items())}
all_ms = [x for v in per.values() for x in v]
out = {"file": index["file"], "bytes": index["bytes"], "sha256": index["sha256"], "relate_db": index["native_relate_version"], "python": platform.python_version(), "machine": platform.processor() or platform.machine(), "reps": a.reps,
       "open_read_only_ms": {"median": round(statistics.median(opens), 2), "max": round(max(opens), 2)}, "queries": len(all_ms), "all_queries_median_ms": round(statistics.median(all_ms), 2), "all_queries_max_ms": round(max(all_ms), 2), "per_query": summary}
a.out.write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")
print(json.dumps({k: out[k] for k in ["open_read_only_ms", "queries", "all_queries_median_ms", "all_queries_max_ms"]}))
