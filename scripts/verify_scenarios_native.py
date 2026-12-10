#!/usr/bin/env python3
"""Check that every territory x scenario gives the same result when applied to a COPY of the
persistent base database as it does in the current in-browser engine.

For each territory and each scenario (12 in total):
  1. capture the app's Cypher journal twice with the bundled WASM engine (reproducibility);
  2. take the statements that follow the common boot prefix (the scenario delta);
  3. copy databases/<territory>.rl to a temp file, replay the delta natively, run the 22 parity
     queries and compare them with what the WASM engine returned;
  4. recompute isolation independently in Python from the native rows (reverse reachability
     from the exits, same rules as the app) and compare with the isolated flags the app wrote;
  5. confirm the original database file is byte-identical afterwards.
Run from the repository root: python scripts/verify_scenarios_native.py [--out report.json]
"""
import argparse, hashlib, json, shutil, subprocess, sys, tempfile, time
from collections import deque
from pathlib import Path
import relate

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).parent))
from build_territory_dbs import canonical, compare_rows, rows, rows_digest, sha256_file  # noqa: E402

TERRITORIES = ["paradise", "villasimius", "monterosso"]


def capture(work, territory, scenario, tag):
    out = work / f"{territory}--{scenario}--{tag}.json"
    subprocess.run(["node", "scripts/capture_relate.mjs", territory, scenario, str(out)], cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
    data = json.loads(out.read_text(encoding="utf-8"))
    out.unlink()  # keep the temp directory small on nearly full disks
    return data


def boot_cut(blank, scenario_journal):
    """Boot statements are identical as a multiset (their order can differ run to run because assets and
    census load concurrently). """
    # The boot prefix ends at the first route reset; what follows in the base capture is the no-op state refresh
    # (route delete and transport state sync), which a scenario replaces with its own delta.
    cut = next(i for i, c in enumerate(blank) if c["query"].startswith("MATCH (r:Route) DETACH DELETE r"))
    if sorted(canonical(c) for c in blank[:cut]) != sorted(canonical(c) for c in scenario_journal[:cut]):
        raise RuntimeError("scenario boot differs from the base build")
    return cut


def independent_isolation(db):
    """Reverse reachability from exits, exactly the app's rule, using only native rows."""
    nodes = {r["i"]: r for r in rows(db, "MATCH (j:Junction) RETURN j.i AS i, j.blocked AS blocked, coalesce(j.isolated,false) AS isolated")}
    edges = rows(db, "MATCH (a:Junction)-[r:ROAD]->(b:Junction) RETURN a.i AS u, b.i AS v, r.blocked AS blocked")
    exits = [r["i"] for r in rows(db, "MATCH (:Exit)-[:AT]->(j:Junction) RETURN j.i AS i")]
    incoming = {i: [] for i in nodes}
    for e in edges:
        incoming[e["v"]].append(e)

    def reach(use_state):
        seen = set()
        dq = deque()
        for x in exits:
            if x not in seen and not (use_state and nodes[x]["blocked"]):
                seen.add(x); dq.append(x)
        while dq:
            v = dq.popleft()
            for e in incoming[v]:
                u = e["u"]
                if u in seen or (use_state and (nodes[u]["blocked"] or nodes[v]["blocked"] or e["blocked"])):
                    continue
                seen.add(u); dq.append(u)
        return seen

    normal, current = reach(False), reach(True)
    iso = {i for i in nodes if i in normal and i not in current}
    app = {i for i, r in nodes.items() if r["isolated"]}
    # assets: isolated when some access junction reached an exit at baseline and none does now
    access = {}
    for r in rows(db, "MATCH (a:Asset)-[:ACCESSES]->(j:Junction) RETURN a.id AS id, j.i AS i"):
        access.setdefault(r["id"], []).append(r["i"])
    asset_iso = {a for a, js in access.items() if any(j in normal for j in js) and not any(j in current for j in js)}
    app_assets = {r["id"] for r in rows(db, "MATCH (a:Asset) WHERE a.isolated = true RETURN a.id AS id")}
    return {"junctions_independent": len(iso), "junctions_app": len(app), "junction_sets_equal": iso == app,
            "assets_independent": len(asset_iso), "assets_app": len(app_assets), "asset_sets_equal": asset_iso == app_assets}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--databases", type=Path, default=ROOT / "databases")
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    report, failures = [], 0
    with tempfile.TemporaryDirectory(prefix=".verify-") as d:
        work = Path(d)
        for territory in TERRITORIES:
            base = args.databases / f"{territory}.rl"
            base_hash = sha256_file(base)
            blank = capture(work, territory, "blank", "a")
            scen_ids = [s["id"] for s in json.loads((ROOT / f"web/data/territories/{territory}/scenarios.json").read_text())]
            for sid in scen_ids:
                t0 = time.time()
                a = blank if sid == "blank" else capture(work, territory, sid, "a")
                b = capture(work, territory, sid, "b")
                cut = boot_cut(blank["journal"], a["journal"])
                reproducible_wasm = sorted(canonical(c) for c in a["journal"]) == sorted(canonical(c) for c in b["journal"]) and canonical([v["expected"] for v in a["verification"]]) == canonical([v["expected"] for v in b["verification"]])
                digests = []
                for run in (1, 2):  # two independent copies -> identical results
                    copy = work / f"{territory}--{sid}--{run}.rl"
                    shutil.copyfile(base, copy)
                    with relate.connect(str(copy)) as db:
                        for call in a["journal"][cut:]:
                            rows(db, call["query"], call["params"])
                    with relate.connect(str(copy), read_only=True) as db:
                        res = {}
                        for chk in a["verification"]:
                            actual = rows(db, chk["query"])
                            compare_rows(chk["expected"], actual, f"{territory}/{sid}/{chk['name']}")
                            res[chk["name"]] = rows_digest(actual)
                        digests.append(res)
                        indep = independent_isolation(db)
                    copy.unlink()
                same_digests = digests[0] == digests[1]
                original_untouched = sha256_file(base) == base_hash
                terr = a["impact"]["territorial"]
                ok = reproducible_wasm and same_digests and original_untouched and indep["junction_sets_equal"] and indep["asset_sets_equal"]
                failures += 0 if ok else 1
                report.append({"territory": territory, "scenario": sid, "delta_statements": len(a["journal"]) - cut,
                               "parity_queries_equal": len(a["verification"]), "wasm_run_reproducible": reproducible_wasm,
                               "native_runs_identical": same_digests, "original_db_unchanged": original_untouched,
                               "isolated_junctions": indep["junctions_app"], "isolated_assets": indep["assets_app"],
                               "independent_check": indep, "ok": ok, "seconds": round(time.time() - t0, 1)})
                print(f"{'OK ' if ok else 'FAIL'} {territory}/{sid}: delta {len(a['journal']) - cut} stmts, isolated junctions {indep['junctions_app']}, assets {indep['assets_app']}, independent BFS equal={indep['junction_sets_equal'] and indep['asset_sets_equal']}")
            assert sha256_file(base) == base_hash
    if args.out:
        args.out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"{len(report) - failures}/{len(report)} scenarios verified")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
