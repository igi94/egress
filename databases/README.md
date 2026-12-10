# Persistent Relate databases (one per territory)

| File | Territory | Dataset version | Nodes | Relationships | Size |
|---|---|---|---|---|---|
| `paradise.rl` | Paradise, California | 2026-12-06-f8795af9 | 31,758 junctions + assets, blocks, … | 63,919 ROAD + links | 42.1 MB |
| `villasimius.rl` | Villasimius, Sardinia | 2026-12-06-10ebcc7d | 8,153 junctions + … | 15,692 ROAD + links | 14.5 MB |
| `monterosso.rl` | Monterosso al Mare, Liguria | 2026-12-06-9b01baac | 20,101 junctions + … | 39,898 ROAD + links | 25.4 MB |

Each file is the **base territory graph**: the exact state Egress builds in memory for the `blank` scenario (no hazards, no closures), written by the native Relate engine (`relate-db` 1.5.0) and checked against the in-browser WASM result with **26 parity queries** per file (22 for the base graph, 4 for the multimodal transport layer). Hazards, closed segments, isolation flags and routes are *scenario* state: Egress creates them at run time, and `scripts/verify_scenarios_native.py` replays them on a copy.

Open read-only, never write to these files:

```sh
pip install relate-db==1.5.0
python3 -c "import relate; db=relate.connect('databases/villasimius.rl', read_only=True); print(list(db.execute('MATCH (j:Junction) RETURN count(j) AS junctions')))"
```

Full guide with queries: [`docs/JUDGES_DATABASES.md`](../docs/JUDGES_DATABASES.md). Schema dump: [`reports/schema.json`](../reports/schema.json). Checksums, counts and query fingerprints: [`index.json`](index.json). Data licences: [`DATA_LICENSES.md`](../DATA_LICENSES.md) and each territory's `sources.json` (OpenStreetMap data is ODbL; attribution © OpenStreetMap contributors).

## Analysis database

`analysis/monterosso-combined-disruption.rl` is a **separate** native file with one complete analysis (Monterosso, Access disruption: candidates, actions, metrics, relations, members, sources). It does not change the three base files above. See [`docs/ANALYSIS_DATABASE.md`](../docs/ANALYSIS_DATABASE.md).
