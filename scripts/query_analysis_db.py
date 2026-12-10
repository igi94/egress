#!/usr/bin/env python3
"""Query the native Relate analysis database WITHOUT the Egress UI (read-only).

  python3 scripts/query_analysis_db.py --list
  python3 scripts/query_analysis_db.py --query rank_restoration_pairs --param metric=buildings --param limit=5
  python3 scripts/query_analysis_db.py --query members_joint_only_assets --param candidate=rc_0547672dc4cad4 --param metric=buildings
  python3 scripts/query_analysis_db.py --cypher "MATCH (c:AnalysisCandidate) RETURN c.id AS id, c.label AS label ORDER BY id"

Parameters: `run` defaults to the analysis stored in index.json. Values are JSON when they parse (numbers, lists), else strings.
Named queries are the same Cypher the browser runs (databases/analysis/queries.json). The connection is read-only.
"""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIR = ROOT / "databases" / "analysis"


def parse(value):
    try:
        return json.loads(value)
    except ValueError:
        return value


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--db", type=Path, default=DIR / "monterosso-combined-disruption.rl")
    p.add_argument("--list", action="store_true", help="list the named queries")
    p.add_argument("--query", help="name of a named query")
    p.add_argument("--cypher", help="ad-hoc read-only Cypher")
    p.add_argument("--param", action="append", default=[], metavar="KEY=VALUE")
    p.add_argument("--show-cypher", action="store_true")
    a = p.parse_args()
    queries = json.loads((DIR / "queries.json").read_text(encoding="utf-8"))
    index = json.loads((DIR / "index.json").read_text(encoding="utf-8"))
    if a.list:
        for name, d in queries.items():
            print(f"{name:34} params={','.join(d['params']) or '-':40} {d['title']}")
        return
    params = {"run": index["analysis_id"], "skip": 0, "limit": 25}
    params.update({k: parse(v) for k, v in (x.split("=", 1) for x in a.param)})
    if a.query:
        if a.query not in queries:
            sys.exit("Unknown query. Use --list.")
        cypher = queries[a.query]["cypher"]
        params = {k: v for k, v in params.items() if k in queries[a.query]["params"]}
        missing = [k for k in queries[a.query]["params"] if k not in params]
        if missing:
            sys.exit("Missing parameters: " + ", ".join(missing))
    elif a.cypher:
        cypher = a.cypher
    else:
        p.error("give --list, --query or --cypher")
    import relate
    with relate.connect(str(a.db), read_only=True) as db:
        result = [dict(r) for r in db.execute(cypher, params)]
    if a.show_cypher:
        print(cypher, json.dumps(params), sep="\n", file=sys.stderr)
    print(json.dumps(result, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
