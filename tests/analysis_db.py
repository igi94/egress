#!/usr/bin/env python3
"""Tests of the native analysis database (databases/analysis). Run from the repository root:  python3 tests/analysis_db.py
Needs relate-db==1.5.0 (pip install -r scripts/requirements-stores.txt). Does not rebuild anything."""
import hashlib
import json
import re
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import relate  # noqa: E402
from build_analysis_db import NAME, verify_database  # noqa: E402
from build_territory_dbs import rows, sha256_file  # noqa: E402

DIR = ROOT / "databases" / "analysis"
DB = DIR / f"{NAME}.rl"
index = json.loads((DIR / "index.json").read_text(encoding="utf-8"))
expected = json.loads((DIR / "wasm_expected.json").read_text(encoding="utf-8"))
queries = json.loads((DIR / "queries.json").read_text(encoding="utf-8"))
checks = 0


def ok(cond, msg):
    global checks
    checks += 1
    if not cond:
        raise AssertionError(msg)


# 1. Checksum, size, pinned version; the three base territory files are untouched.
ok(sha256_file(DB) == index["sha256"] and DB.stat().st_size == index["bytes"], "analysis database checksum")
ok(index["native_relate_version"] == "1.5.0", "pinned engine version")
base = json.loads((ROOT / "databases" / "index.json").read_text(encoding="utf-8"))
for item in base["stores"]:
    ok(sha256_file(ROOT / "databases" / item["file"]) == item["sha256"], f"{item['file']} must not change")
ok(DB.stat().st_size < 50 * 1024 * 1024, "GitHub soft limit")

# 2. Full parity with the WASM engine (metrics, member IDs, 142 named queries) on the read-only file.
summary = verify_database(DB, expected, relate, index)
ok(summary["named_queries"] >= 100 and summary["member_ids"] > 1000, "parity coverage")
ok(summary == {k: v for k, v in index["verification"].items() if k != "wasm_expected_sha256"}, "summary equals the recorded one")

# 3. Headline numbers of the approved Monterosso result, read natively.
with relate.connect(str(DB), read_only=True) as db:
    run = index["analysis_id"]
    recovered = {r["label"]: (r["recovered"], r["joint_extra"]) for r in rows(db, queries["rank_restoration_pairs"]["cypher"], {"run": run, "metric": "buildings", "limit": 5})}
    ok(recovered == {"Hypothetical coastal flood + Assumed landslide": (255, 0)}, f"pair result {recovered}")
    singles = {r["label"]: r["n"] for r in rows(db, "MATCH (:AnalysisRun {id:$r})-[:EVALUATED]->(c:AnalysisCandidate {kind:'restoration_single'})-[:HAS_METRIC]->(m:AnalysisMetric {key:'buildings'}) RETURN c.label AS label, m.recovered_count AS n", {"r": run})}
    ok(sorted(singles.values()) == [241, 249], f"singles {singles}")
    # combined-only members (lost only with both obstacles): native distinct count == engine count == 235, every member has an access junction and a source
    pair = next(c for c in expected["candidates"] if c["kind"] == "pair")["candidate_id"]
    combined = next(c for c in expected["candidates"] if c["kind"] == "interaction")["candidate_id"]
    joint = rows(db, queries["members_joint_only_assets"]["cypher"] if "members_joint_only_assets" in queries else queries["joint_only_assets"]["cypher"], {"run": run, "candidate": combined, "metric": "buildings", "skip": 0, "limit": 1000})
    sites = {r["site"] for r in joint}
    ok(len(sites) == 235 and sites == set(expected["members"][combined]["buildings"]["JOINT_ONLY"]), "235 combined-only sites, exact IDs")
    ok(all(r["access_node"] is not None and r["source"] for r in joint), "every joint-only site has access junction and source")
    # blocked segments: AnalysisSegment ids exist as real directed ROAD segments of the territory graph
    seg = rows(db, "MATCH (s:AnalysisSegment {run_id:$r}) WITH collect(s.stable_id) AS ids MATCH ()-[x:ROAD]->() WHERE x.stable_id IN ids RETURN count(DISTINCT x.stable_id) AS n, size(ids) AS total", {"r": run})[0]
    ok(seg["n"] == seg["total"] == 90, f"segments {seg}")
    # scenario state travelled with the graph: both hazards, with their blocked segments
    hz = rows(db, "MATCH (h:Hazard) RETURN h.id AS id ORDER BY id")
    ok(len(hz) == 2, "two scenario hazards")
    # read-only: writes are refused
    try:
        rows(db, "CREATE (:Intruder {id:1})")
        ok(False, "write on a read-only connection must fail")
    except AssertionError:
        raise
    except Exception:
        ok(True, "read-only")

# 4. The comparison is real: corrupting one membership relationship in a COPY must be detected.
with tempfile.TemporaryDirectory() as tmp:
    copy = Path(tmp) / "copy.rl"
    shutil.copyfile(DB, copy)
    with relate.connect(str(copy)) as db:
        rows(db, "MATCH (m:AnalysisMetric {id:$m})-[x:RECOVERS]->(:Asset) WITH x LIMIT 1 DELETE x", {"m": f"{run}|{pair}|buildings"})
    try:
        verify_database(copy, expected, relate)
        ok(False, "tampered copy must fail verification")
    except RuntimeError:
        ok(True, "tamper detected")

# 5. No secret or private URL in the shipped files.
bad = re.compile(rb"(sk-[A-Za-z0-9]{16,}|api[_-]?key|bearer |claude\.ai|session_01|anthropic\.com/code)", re.I)
for f in [DB, DIR / "index.json", DIR / "queries.json", DIR / "wasm_expected.json"]:
    ok(not bad.search(f.read_bytes()), f"{f.name} contains a key-shaped or private string")
# 6. Route dependencies (R07): the three native queries, recorded from the WASM engine, return identical rows on the native files.
from build_territory_dbs import compare_rows  # noqa: E402
import os
fixture_path = Path(os.environ.get("EGRESS_ROUTE_FIXTURE", str(ROOT / "tests" / "fixtures" / "route_dependency_monterosso.json")))
fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
files = {"base": ROOT / "databases" / "monterosso.rl", "analysis": DB}
names = set()
for item in fixture["queries"]:
    with relate.connect(str(files[item["db"]]), read_only=True) as db:
        actual = rows(db, item["cypher"], item["params"])
    compare_rows(item["rows"], actual, f"route query {item['name']} on {item['db']}")
    names.add(item["name"])
    ok(True, "route query parity")
ok(names == {"route_segments", "shared_segments", "route_hazards"}, f"all three route queries replayed: {names}")
ok(any(q["name"] == "shared_segments" and q["rows"] for q in fixture["queries"]), "a recorded shared-segment result is non-empty")
print(f"analysis database tests passed: {checks} checks")
