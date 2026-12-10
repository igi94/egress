# Relational comparison of saved analyses

Where: Impact view → Resilience card → **Recent analyses** (a disclosure at the bottom; no new page, no new tab).

## What it does

The browser keeps the last three verified analyses of the current territory in this tab (Relate ledger plus in-memory exact sets; nothing is persisted). Pick two, choose a measure in the existing *Measure* selector, and press **Compare selected**.

1. **Matching.** Candidates of the two analyses are paired by their *blocked footprint* (the hash of the effective blocked segments and junctions of their actions) and kind. Labels and IDs are never used. Same territory, dataset version, algorithm version and schema version are required; otherwise nothing is paired and the card says so.
2. **Aggregate change.** For every paired candidate: `A → B (+n)` with the measure's headline number. A measure that is unavailable for a side is shown as *Unavailable, not zero* and cannot be compared.
3. **Exact members.** *Compare members* materialises the exact member lists of both candidates (if they are not already) and asks Relate for native set operations over the two memberships: **in both**, **only A**, **only B** (and the same for the "only together" subset of a pair, or the additional-loss set of a combined effect). Counts are validated before display: `common + only A = total A` and `common + only B = total B`, where each total is that analysis's own native distinct count. If they do not reconcile, no intersection is shown.
4. **Members.** Each part can be paged (10 at a time) with name and source.
5. **Provenance.** *Native queries run* lists each named query and its row count.

## Rules that keep it honest

* **Run identity.** Every comparison query is scoped to both runs: it uses the `AnalysisMetric` IDs `<run>|<candidate>|<measure>`. The old `shared_sites` query (one run only) is not used.
* **Different backgrounds.** If the two scenarios differ (other active obstacles), the card says *Different scenarios* and why the same footprint can give different numbers. The result is a comparison of the two runs, not a claim about the footprint alone.
* **Immutability.** Comparison reads ledger relationships to the territory's own nodes. It never touches hazards, flags, routes, the share state or the editor (tests compare the whole live state before and after). An analysis keeps its own copies of its actions; deleting one run leaves the other intact.
* **Dataset compatibility.** Runs of another dataset version never pair (query-level, tested with a second `Dataset` node).
* **No estimate.** If membership is not materialised (over the 120,000-relationship budget per run, verification failure, run no longer stored) the card shows only the aggregate counts and says that no intersection or difference is estimated.
* **Limits.** Two selections, one measure, three stored analyses, at most 50 matched candidates (8 shown).

## Native queries (`web/resilience-store.js`)

`compare_candidates` plus, for each of `RECOVERS`, `JOINT_ONLY`, `OVERLAPS`, `LOSES` and each part `common`, `only_a`, `only_b`: `cmp_<rel>_<part>_count` and `cmp_<rel>_<part>_{assets,nodes,zones}`. Example (parts differ only in the pattern):

```cypher
MATCH (mb:AnalysisMetric {id:$mb})
MATCH (ma:AnalysisMetric {id:$ma})-[:RECOVERS]->(t)
WHERE NOT (mb)-[:RECOVERS]->(t)
RETURN count(DISTINCT t) AS n            // cmp_recovers_only_a_count
```

Parameters are validated (`ma`, `mb` must match `an_<hex14>|rc|ic_<hex14>|<measure>`); neither a user nor a language model can supply Cypher.

## Verified example (real app, test fixture)

This example uses the earlier Monterosso preset "Access disruption" (obstacles *Via Fegina* and *Closed zone 3*), kept as the fixture `legacyCombined` in `tests/preset_fixtures.mjs` and checked by `tests/analysis_compare_wasm.mjs`. The shipped preset is now "Station access cut". Run A has both obstacles; run B was run after *Closed zone 3* was removed. The single removal of *Via Fegina* matches in both: A regains **73** buildings (the other obstacle still blocks), B regains **134**. Natively: **73 in both, 0 only in A, 61 only in B**, validated (73 + 0 = 73, 73 + 61 = 134). The 61 are exactly the buildings the pair needed both obstacles removed to recover in run A.

## Tests

`tests/analysis_compare.mjs` (bare engine, checked against the independent oracle: different background with 0 common members, partial intersection, identical runs, dataset mismatch, unavailable measure, unmaterialised and over-budget membership, parameter injection, immutability), `tests/analysis_compare_wasm.mjs` (real app, exact IDs of every part), `tests/analysis_compare_browser.mjs` (UI at 320, 390 and desktop widths, keyboard use, touch targets, no overflow).
