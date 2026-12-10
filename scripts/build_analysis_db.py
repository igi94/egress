#!/usr/bin/env python3
"""Build and verify the native Relate demo database of ONE complete resilience analysis.

Default target: Monterosso al Mare, scenario "Access disruption" (id combined-disruption).
The analysis runs in Egress with the bundled Relate WASM (scripts/capture_analysis.mjs); every successful
write statement (base graph, scenario state, AnalysisRun/Candidate/Action/Metric/Segment ledger and the exact
membership relationships of ALL candidates) is replayed through native Relate (`relate-db`, pinned) into a new .rl file.

The file is then closed, reopened READ-ONLY and compared with what the WASM engine produced:
metric rows, exact member IDs per candidate/metric/relationship, and every named ledger query (same Cypher, same parameters).

  python3 scripts/build_analysis_db.py                 # build into databases/analysis (refuses to overwrite)
  python3 scripts/build_analysis_db.py --verify-only   # reopen the committed file read-only and re-check everything
Run from the repository root. No API key, no network, no raw downloads.
"""
import argparse
import hashlib
import importlib.metadata
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from build_territory_dbs import VERSION, canonical, compare_rows, rows, rows_digest, sha256_file  # noqa: E402

TERRITORY, SCENARIO = "monterosso", "combined-disruption"
NAME = "monterosso-combined-disruption"
OUT = ROOT / "databases" / "analysis"
TARGET = {"nodes": ("Junction", "id"), "zones": ("CensusBlock", "id")}
REL_LABEL = {"RECOVERS", "JOINT_ONLY", "OVERLAPS", "LOSES"}


def native_members(db, run, cand, metric, rel):
    label, key = TARGET.get(metric, ("Asset", "id"))
    result = rows(db, f"MATCH (:AnalysisMetric {{id:$mid}})-[:{rel}]->(t:{label}) RETURN t.{key} AS id", {"mid": f"{run}|{cand}|{metric}"})
    return [r["id"] for r in result]


def verify_database(path, expected, relate, index=None):
    """Compare the native read-only database with the WASM results. Returns a summary dict."""
    before = sha256_file(path)
    if index and before != index["sha256"]:
        raise RuntimeError("file checksum mismatch")
    summary = {"metric_rows": 0, "membership_sets": 0, "member_ids": 0, "named_queries": 0, "named_rows": 0}
    run = expected["analysis_id"]
    with relate.connect(str(path), read_only=True) as db:
        # 1. Run header and dataset identity.
        header = rows(db, "MATCH (r:AnalysisRun {id:$id}) RETURN r.status AS status, r.territory_id AS territory, r.dataset_version AS version, r.scenario_fingerprint AS fp, r.metric AS metric, r.tested AS tested", {"id": run})
        want = [{"status": "verified", "territory": expected["territory"], "version": expected["dataset_version"], "fp": expected["scope"]["scenario_fingerprint"], "metric": expected["metric"], "tested": len(expected["candidates"])}]
        if header != want:
            raise RuntimeError(f"run header mismatch: {header} != {want}")
        dataset = rows(db, "MATCH (r:AnalysisRun {id:$id})-[:EVALUATED_WITH]->(d:Dataset) RETURN d.territory_id AS t, d.version AS v", {"id": run})
        if dataset != [{"t": expected["territory"], "v": expected["dataset_version"]}]:
            raise RuntimeError("analysis is not linked to its dataset")
        # 2. Every candidate x metric summary row.
        for c in expected["candidates"]:
            native = {r["key"]: r for r in rows(db, "MATCH (:AnalysisCandidate {id:$c, run_id:$run})-[:HAS_METRIC]->(m:AnalysisMetric) RETURN m.key AS key, m.available AS available, m.recovered_count AS recovered_count, m.remaining_loss_count AS remaining_loss_count, m.joint_extra AS joint_extra, m.overlap_count AS overlap_count, m.background_loss AS background_loss, m.a_increment AS a_increment, m.b_increment AS b_increment, m.both_increment AS both_increment, m.combined_only AS combined_only, m.membership_status AS membership_status", {"c": c["candidate_id"], "run": run})}
            if set(native) != set(c["metrics"]):
                raise RuntimeError(f"{c['candidate_id']}: metric keys differ")
            for key, m in c["metrics"].items():
                n = native[key]
                if n["available"] != (m.get("available") is not False):
                    raise RuntimeError(f"{c['candidate_id']}/{key}: availability differs")
                if n["available"]:
                    for field in ["recovered_count", "remaining_loss_count", "joint_extra", "background_loss", "a_increment", "b_increment", "both_increment", "combined_only"]:
                        if (m.get(field) if m.get(field) is not None else -1) != n[field]:
                            raise RuntimeError(f"{c['candidate_id']}/{key}.{field}: engine {m.get(field)} != native {n[field]}")
                    if (m.get("overlap_count", m.get("overlap")) if m.get("overlap_count", m.get("overlap")) is not None else -1) != n["overlap_count"]:
                        raise RuntimeError(f"{c['candidate_id']}/{key}.overlap differs")
                summary["metric_rows"] += 1
        # 3. Exact member IDs: native set == engine set, no duplicates, for every relationship.
        for cand, per_metric in expected["members"].items():
            for metric, rels in per_metric.items():
                for rel, ids in rels.items():
                    got = native_members(db, run, cand, metric, rel)
                    if len(got) != len(set(got)) or sorted(got, key=str) != sorted(ids, key=str):
                        raise RuntimeError(f"{cand}/{metric}/{rel}: member IDs differ (engine {len(ids)}, native {len(got)})")
                    summary["membership_sets"] += 1
                    summary["member_ids"] += len(ids)
        # 4. Every named ledger query: same Cypher text and parameters as on WASM.
        for item in expected["named"]:
            definition = expected["query_definitions"][item["name"]]
            actual = rows(db, definition["cypher"], item["params"])
            compare_rows(item["rows"], actual, f"{item['name']} {json.dumps(item['params'], sort_keys=True)[:120]}")
            summary["named_queries"] += 1
            summary["named_rows"] += len(actual)
        # 5. Totals.
        for label, n in expected["counts"]["ledger"].items():
            got = rows(db, f"MATCH (n:{label}) RETURN count(n) AS n")[0]["n"]
            if got != n:
                raise RuntimeError(f"{label}: {got} != {n}")
        for rel, n in expected["counts"]["membership_relationships"].items():
            got = rows(db, f"MATCH (:AnalysisMetric)-[x:{rel}]->() RETURN count(x) AS n")[0]["n"]
            if got != n:
                raise RuntimeError(f"{rel}: {got} != {n}")
        nodes = rows(db, "MATCH (n) RETURN count(n) AS n")[0]["n"]
        rels = rows(db, "MATCH ()-[r]->() RETURN count(r) AS n")[0]["n"]
        if (nodes, rels) != (expected["counts"]["nodes"], expected["counts"]["relationships"]):
            raise RuntimeError("total node/relationship counts differ from the WASM graph")
        summary["nodes"], summary["relationships"] = nodes, rels
    if sha256_file(path) != before:
        raise RuntimeError("read-only inspection modified the file")
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, default=OUT)
    parser.add_argument("--verify-only", action="store_true", help="Reopen the committed database read-only; do not rebuild")
    args = parser.parse_args()
    import relate
    version = importlib.metadata.version("relate-db")
    if version != VERSION:
        raise RuntimeError(f"Install pinned relate-db=={VERSION}; found {version}")
    out = args.output.resolve()
    db_path, index_path, expected_path, queries_path = out / f"{NAME}.rl", out / "index.json", out / "wasm_expected.json", out / "queries.json"
    if args.verify_only:
        index = json.loads(index_path.read_text(encoding="utf-8"))
        expected = json.loads(expected_path.read_text(encoding="utf-8"))
        summary = verify_database(db_path, expected, relate, index)
        print("Read-only verification passed:", json.dumps(summary))
        return
    if any(p.exists() for p in [db_path, index_path, expected_path, queries_path]):
        raise RuntimeError("Refusing to overwrite the analysis database. Use a fresh --output directory.")
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".build-", dir=out) as directory:
        work = Path(directory)
        capture = work / "capture.json"
        subprocess.run(["node", "scripts/capture_analysis.mjs", TERRITORY, SCENARIO, str(capture)], cwd=ROOT, check=True)
        data = json.loads(capture.read_text(encoding="utf-8"))
        if data["format"] != 1 or (data["territory"], data["scenario"]) != (TERRITORY, SCENARIO) or not data["journal"]:
            raise RuntimeError("Unexpected capture")
        path = work / f"{NAME}.rl"
        with relate.connect(str(path)) as db:
            for index, call in enumerate(data["journal"], 1):
                try:
                    rows(db, call["query"], call["params"])
                except Exception as exc:
                    raise RuntimeError(f"journal statement {index} failed: {call['query'][:200]}") from exc
        expected = {k: data[k] for k in ["format", "territory", "scenario", "dataset_version", "analysis_id", "metric", "scope", "candidates", "members", "named", "counts", "query_definitions"]}
        summary = verify_database(path, expected, relate)
        item = {"file": path.name, "bytes": path.stat().st_size, "sha256": sha256_file(path), "territory": TERRITORY, "scenario": SCENARIO, "scenario_title": data["scenario_title"],
                "dataset_version": data["dataset_version"], "analysis_id": data["analysis_id"], "pinned_clock": data["pinned_clock"], "metric": data["metric"],
                "coverage": data["coverage"], "interaction_coverage": data["interaction_coverage"], "journal_statements": len(data["journal"]),
                "native_relate_version": version, "graph_counts": data["counts"], "verification": dict(summary),
                "action_labels": data["action_labels"], "origin": "Egress bundled Relate WASM analysis; write statements replayed through native Relate; reopened read-only and compared with the WASM results"}
        item["verification"]["wasm_expected_sha256"] = hashlib.sha256(canonical(expected).encode()).hexdigest()
        (work / "index.json").write_text(json.dumps(item, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        (work / "wasm_expected.json").write_text(json.dumps(expected, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        (work / "queries.json").write_text(json.dumps(data["query_definitions"], ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        # Re-verify the exact file that is published (checksum from index.json).
        summary2 = verify_database(path, expected, relate, item)
        assert summary2 == {k: v for k, v in summary.items()}, "re-verification differs"
        for target in [path, work / "index.json", work / "wasm_expected.json", work / "queries.json"]:
            target.replace(out / target.name)
    print(f"Built {db_path.name}: {json.dumps(summary)}")


if __name__ == "__main__":
    main()
