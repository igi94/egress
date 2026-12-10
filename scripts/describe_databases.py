#!/usr/bin/env python3
"""Print labels, relationship types, property keys and counts of each persistent database (read-only)."""
import json, sys
from pathlib import Path
import relate
ROOT = Path(__file__).resolve().parents[1]
out = {}
for t in ["paradise", "villasimius", "monterosso"]:
    with relate.connect(str(ROOT / "databases" / f"{t}.rl"), read_only=True) as db:
        q = lambda s: [dict(r) for r in db.execute(s)]
        labels = {}
        for r in q("MATCH (n) UNWIND labels(n) AS l RETURN l AS label, count(*) AS n ORDER BY label"):
            props = q(f"MATCH (n:{r['label']}) WITH n LIMIT 1 RETURN keys(n) AS k")
            labels[r["label"]] = {"count": r["n"], "properties": sorted(props[0]["k"]) if props else []}
        rels = {r["t"]: {"count": r["n"]} for r in q("MATCH ()-[r]->() RETURN type(r) AS t, count(*) AS n ORDER BY t")}
        for name in rels:
            p = q(f"MATCH (a)-[r:{name}]->(b) WITH labels(a)[0] AS f, labels(b)[0] AS t, keys(r) AS k LIMIT 1 RETURN f, t, k")
            rels[name].update({"from": p[0]["f"], "to": p[0]["t"], "properties": sorted(p[0]["k"])})
        try: idx = [dict(r) for r in db.execute("SHOW INDEXES")]
        except Exception as e: idx = [str(e)]
        out[t] = {"labels": labels, "relationships": rels, "indexes": idx}
json.dump(out, sys.stdout, indent=1, default=str)
