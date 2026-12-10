#!/usr/bin/env python3
"""Replay Egress's successful WASM Cypher journal into native persistent Relate.
Generate three real .rl snapshots; verify the native store after close/reopen.
Run from the repository root. No app API keys or raw downloads required.
"""
import argparse
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CONFIG = [["paradise","blank"],["villasimius","blank"],["monterosso","blank"]]  # base territory databases: no hazards, no scenario edits
VERSION = "1.5.0"


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def rows(conn, query, params=None):
    return [dict(row) for row in conn.execute(query, params)]


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def rows_digest(result):
    # Compare as a multiset; native/WASM collation order can differ.
    lines = sorted(canonical(row) for row in result)
    return hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()


def same(a, b):
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        if isinstance(a, int) and isinstance(b, int):
            return a == b
        return math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-10)
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    return a == b


def compare_rows(expected, actual, label):
    # All parity queries have explicit ordering by stable keys. If collation
    # differs, compare sorted canonical rows as a fallback.
    if same(expected, actual):
        return
    if same(sorted(expected, key=canonical), sorted(actual, key=canonical)):
        return
    raise RuntimeError(f"{label}: WASM/native result mismatch ({len(expected)} vs {len(actual)} rows)")


def verify_snapshot(path, item, relate):
    if sha256_file(path) != item["sha256"]:
        raise RuntimeError(f"{path.name}: file checksum mismatch")
    with relate.connect(str(path), read_only=True) as db:
        for check in item["checks"]:
            actual = rows(db, check["query"])
            if len(actual) != check["rows"] or rows_digest(actual) != check["sha256"]:
                raise RuntimeError(f"{path.name}: read-only parity check failed: {check['name']}")
    if sha256_file(path) != item["sha256"]:
        raise RuntimeError(f"{path.name}: read-only inspection modified file")


def build_one(work, territory, scenario, relate):
    capture = work / f"{territory}.json"
    path = work / f"{territory}.rl"
    subprocess.run(["node", "scripts/capture_relate.mjs", territory, scenario, str(capture)], cwd=ROOT, check=True)
    data = json.loads(capture.read_text(encoding="utf-8"))
    if data["format"] != 1 or (data["territory"], data["scenario"]) != (territory, scenario):
        raise RuntimeError("Unexpected capture identity")
    if len(data["journal"]) == 0:
        raise RuntimeError("Empty Cypher journal")
    # Replay every statement through the native engine, not a bespoke serializer.
    with relate.connect(str(path)) as db:
        for index, call in enumerate(data["journal"], 1):
            try:
                rows(db, call["query"], call["params"])
            except Exception as exc:
                raise RuntimeError(f"{territory}: journal statement {index} failed: {call['query']}") from exc
    # A successful reopen proves the data is persisted, not just in memory.
    checks = []
    with relate.connect(str(path), read_only=True) as db:
        for check in data["verification"]:
            actual = rows(db, check["query"])
            compare_rows(check["expected"], actual, f"{territory}/{check['name']}")
            checks.append({"name": check["name"], "query": check["query"], "rows": len(actual), "sha256": rows_digest(actual)})
    counts = data["graph_counts"]
    counts_by_query = {c["name"]: c["rows"] for c in checks}
    for key, query in [("junctions", "junctions"), ("segments", "roads"), ("exits", "exits")]:
        if counts[key] != counts_by_query[query]:
            raise RuntimeError(f"{territory}: dataset count mismatch for {key}")
    item = {
        "territory": territory, "scenario": scenario, "dataset_version": data["dataset_version"],
        "file": path.name, "bytes": path.stat().st_size, "sha256": sha256_file(path),
        "journal_statements": len(data["journal"]), "graph_counts": counts,
        "modeled_impact": data["impact"]["territorial"],
        "native_relate_version": importlib.metadata.version("relate-db"),
        "checks": checks,
    }
    verify_snapshot(path, item, relate)
    print(f"Verified persistent {path.name}: {counts}, {len(checks)} parity checks, {item['bytes']:,} bytes")
    return item


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "databases")
    parser.add_argument("--verify-only", action="store_true", help="Reopen the files listed in index.json; do not rebuild")
    args = parser.parse_args()
    import relate
    version = importlib.metadata.version("relate-db")
    if version != VERSION:
        raise RuntimeError(f"Install pinned relate-db=={VERSION}; found {version}")
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    index_path = out / "index.json"
    if args.verify_only:
        index = json.loads(index_path.read_text(encoding="utf-8"))
        if index["format"] != 1 or len(index["stores"]) != len(CONFIG):
            raise RuntimeError("Invalid snapshot index")
        expected = set(tuple(x) for x in CONFIG)
        if {(x["territory"], x["scenario"]) for x in index["stores"]} != expected:
            raise RuntimeError("Snapshot set mismatch")
        for item in index["stores"]:
            filename = f"{item['territory']}.rl"
            if filename != item["file"]:
                raise RuntimeError("Invalid store filename")
            verify_snapshot(out / filename, item, relate)
            print("Read-only verification passed:", filename)
        return
    targets = [out / f"{t}.rl" for t, s in CONFIG] + [index_path]
    if any(path.exists() for path in targets):
        raise RuntimeError("Refusing to overwrite snapshots. Use a fresh --output directory.")
    # Keep journals and partial stores out of the committed files. Publish only
    # after ALL three databases pass read-only verification.
    with tempfile.TemporaryDirectory(prefix=".build-", dir=out) as directory:
        work = Path(directory)
        items = [build_one(work, t, s, relate) for t, s in CONFIG]
        index = {"format": 1, "origin": "Egress bundled Relate WASM base-territory build (blank scenario); replayed through native Relate",
                 "native_relate_version": version, "stores": items}
        (work / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        for target in targets:
            (work / target.name).replace(target)


if __name__ == "__main__":
    main()
