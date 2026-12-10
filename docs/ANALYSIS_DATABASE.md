# Native Relate database of one complete analysis

`databases/analysis/monterosso-combined-disruption.rl` (28.4 MB, `relate-db` 1.5.0) holds **one complete resilience analysis**: Monterosso al Mare, preset **Station access cut** (`combined-disruption`: *Hypothetical coastal flood* and *Assumed landslide*), metric *buildings with exit access*.
It is a real native Relate file, written and queried by the native engine. It is not a JSON dump renamed `.rl`, and you do not need Egress, a browser or an API key to read it.

## What is inside

| Part | Content |
|---|---|
| Territory graph | The Monterosso base graph (junctions, directed `ROAD` segments, assets with `ACCESSES`, census zones, sources, transport layer) in the state Egress has after loading the scenario: the two hazards, closed segments, isolation flags. The three base files in `databases/*.rl` are **not modified**; this file is a separate build. |
| `AnalysisRun` | `an_19232ef6bae980`: territory, dataset version, scenario fingerprint, coverage (2 actions, 4 candidates, exhaustive), status `verified`, `EVALUATED_WITH` the dataset. |
| `AnalysisAction` / `AnalysisSegment` | The 2 obstacles (immutable copies of their definitions) and their 90 blocked directed segments, `BLOCKED_SEGMENT`, `FROM`/`TO` junctions. `AnalysisSegment.stable_id` equals `ROAD.stable_id` of the real graph. |
| `AnalysisCandidate` | 4 candidates: 2 single removals, 1 pair removal, 1 combined-effect pair (`INCLUDES_ACTION`). |
| `AnalysisMetric` | 8 metrics per candidate (32 rows): counts, increments, availability and reason. Unavailable is stored as unavailable, never as zero. |
| Exact membership | `RECOVERS` (3,762), `JOINT_ONLY` (1,164), `OVERLAPS` (1,164), `LOSES` (1,299) relationships from every metric to the real `Asset`, `Junction` or `CensusBlock` nodes, for **all** candidates (the browser materialises only the top ones). |
| Sources | Members keep `ACCESSES` to their junctions and `FROM_SOURCE` to the `Source` node with licence and attribution (OpenStreetMap, ODbL). |

Headline result, read natively: removing the flood alone recovers **249** buildings, removing the landslide alone **241**; removing both recovers **255**, not 490, because **235** buildings come back with either removal (`overlap`). No building needs both removals (`joint_extra = 0`). Read the other way (combined disruption), the flood alone cuts 14 buildings off, the landslide alone 6, both together 255: **235 lose access only when both obstacles are active** (`combined_only = 235`).

## Reproduce (fresh machine)

```sh
pip install -r scripts/requirements-stores.txt        # relate-db==1.5.0
python3 scripts/build_analysis_db.py --verify-only    # reopen READ-ONLY and compare with the recorded WASM results
python3 tests/analysis_db.py                          # 28 checks, including tamper detection on a copy
```

`--verify-only` checks the SHA-256 in `databases/analysis/index.json`, then compares the native file with `wasm_expected.json` (what the in-browser WASM engine produced): 32 metric rows, **56 membership sets / 7,389 member IDs compared as exact sets**, and **142 named-query results** (same Cypher text and parameters, 5,227 rows), plus node/relationship totals. It also confirms the check did not modify the file.

To rebuild (new directory only; it refuses to overwrite): `python3 scripts/build_analysis_db.py --output /tmp/analysis-check`. The build runs the analysis on the bundled WASM (`scripts/capture_analysis.mjs`, pinned clock so the analysis ID is stable), replays every write statement through native Relate, and runs the same verification. Rebuilt files carry the same analysis ID and content but are not byte-identical (the storage engine writes internal metadata), so the **committed SHA-256 is the identity of the published file**.

## Judge queries (no Egress)

```sh
python3 scripts/query_analysis_db.py --list                       # 80 named queries, same Cypher as the browser
python3 scripts/query_analysis_db.py --query runs
python3 scripts/query_analysis_db.py --query rank_restoration_pairs --param metric=buildings --param limit=5
python3 scripts/query_analysis_db.py --query count_overlaps --param candidate=rc_036d9e23fca7cd --param metric=buildings
python3 scripts/query_analysis_db.py --query members_overlaps_assets --param candidate=rc_036d9e23fca7cd --param metric=buildings --param limit=5
python3 scripts/query_analysis_db.py --cypher "MATCH (c:AnalysisCandidate)-[:INCLUDES_ACTION]->(a:AnalysisAction) RETURN c.id AS candidate, c.kind AS kind, collect(a.label) AS actions ORDER BY candidate"
```

Verified outputs (2026-12-09): `runs` returns `an_19232ef6bae980` (status `verified`, 4 candidates tested, dataset `2026-12-09-e36e9a8b`); the ranking returns `rc_036d9e23fca7cd` (*Hypothetical coastal flood + Assumed landslide*: 255 recovered, 0 joint extra, 235 overlap); `count_overlaps` returns 235 distinct members and 235 relationships, each listed by `members_overlaps_assets` with its access junction and the source *OpenStreetMap regional extract*. The two obstacles share no blocked segment in this preset, so `still_blocked_segments` returns no rows.

Or open it directly:

```python
import relate
db = relate.connect("databases/analysis/monterosso-combined-disruption.rl", read_only=True)
print(list(db.execute("MATCH (r:AnalysisRun) RETURN r.id AS id, r.status AS status, r.tested AS tested")))
```

## Limits

* The file is a snapshot of one analysis. The analysis itself (reachability, set algebra) is computed in JavaScript; Relate stores it and answers queries over it. The check proves storage and query parity with the WASM engine, not independent geographic validation.
* The membership counts are model results for a hypothetical removal of obstacles, not a prediction of events and not a count of people.
* Only this one analysis is shipped. Saved-analysis comparison across runs is done in the app on the browser ledger (see `docs/ANALYSIS_COMPARISON.md`).
* ODbL applies to the OpenStreetMap-derived content; see `DATA_LICENSES.md`.
