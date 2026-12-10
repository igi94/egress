# Resilience analysis: method

This document defines exactly what the resilience analysis computes, which part runs in JavaScript, which part runs in Relate, and what it does **not** claim.
Implementation: `web/resilience.js` (pure set algebra), `web/resilience-store.js` (Relate ledger and named queries), `web/app.js` (adapter to the routing engine).

## 1. What is analysed

The active obstacles of the current scenario are *actions* A1…An. Each action blocks a fixed set of directed road segments and junctions (taken from the live scenario, verified against the `BLOCKS` relationships in Relate before every run).
The analysis answers two questions, always on the *current* scenario and never by editing it:

1. **Restoration.** If one obstacle, or a pair of obstacles, were removed (a hypothetical model edit), which mapped items regain a directed road path to a model exit?
2. **Combined effects.** For a pair of obstacles, which items lose access only when both are present, as opposed to when either is present alone?

## 2. Loss sets

For a set of active blockers C, `L_m(C)` is the **exact set of stable identifiers** that lose access, for each metric m:
road nodes, buildings, service sites, responder access, healthcare, food, fuel, census zones.
`L_m(C)` is produced by the same directed-reachability code that drives the Impact panel (`effectsOf`) on the original topology.
A metric that cannot be computed for the territory (for example no mapped fuel site with a road link) is **unavailable** and carries a reason; it is `null`, never `0`.
Counts are always the cardinality of the exact set, so they are distinct by construction.

## 3. Restoration

With `R ⊆ C` removed: `G(R) = L(C) − L(C∖R)` (items recovered).
For a pair {A,B}: `joint_extra = G(AB) − (G(A) ∪ G(B))` (recovered only when both are removed) and `overlap = |G(A) ∩ G(B)|`.
The code raises an error, it does not clamp, if monotonicity is violated (`L(C∖R) ⊄ L(C)`) or if `G(A) ∪ G(B) ⊄ G(AB)`. A recovery is therefore never negative and the singles are never summed when they overlap.

## 4. Combined effects

Fix the background `K = C∖{A,B}` (all other active obstacles stay in force).
`L0 = L(K)`, `LA = L(K ∪ {A})`, `LB = L(K ∪ {B})`, `LAB = L(C)`. Increments: `DA = LA − L0`, `DB = LB − L0`, `DAB = LAB − L0`.
`combined_only = DAB − (DA ∪ DB)` and `overlap = DA ∩ DB`. Both attribution sets are exact and reported with their counts; a zero is a measured zero for the tested pair.
All variants are shared with the restoration analysis through a variant cache, so a metric change in the UI reorders existing results and does not run routing again.

## 5. Candidate selection and coverage

If there are at most 12 active actions, every single and every pair is evaluated (exhaustive). With more, the 20 singles with the largest blocked footprint are evaluated and pairs are drawn from at most 12 actions
(top by the selected metric plus up to four zero-recovery singles). The result then states `exhaustive: false` and the tested/eligible counts. **No result is described as a global optimum when coverage is not exhaustive.**

## 6. Evidence and the JavaScript / Relate split

| Step | Where | Why |
|---|---|---|
| Directed reachability (Dijkstra-style search on original arcs) | JavaScript | Relate/Cypher is not used as a shortest-path or reachability engine here, and nothing is presented as a Cypher algorithm |
| Set algebra, ranking, coverage | JavaScript (`resilience.js`), tested against an independent oracle | exactness |
| Storage of every analysis as a graph (`AnalysisRun`, `AnalysisCandidate`, `AnalysisAction`, `AnalysisMetric`, `AnalysisSegment` and `RECOVERS/JOINT_ONLY/OVERLAPS/LOSES` relationships to the real `Asset`/`Junction`/`CensusBlock` nodes) | Relate | queryable, comparable, tied to the dataset version |
| Evidence: distinct counts, member lists with access junctions and provenance, blocked segments, comparison of saved analyses | Relate named, parameterised native queries | the shown members and counts come from graph queries, compared with the engine counts |

Runs are written staged (`building` → `verified`); failure or cancellation deletes everything the run created. At most three runs are kept for the current tab session. The oldest is evicted only after a new run has been verified, so a failed or cancelled run never removes the last verified one. A run that has been evicted can no longer open Evidence or Preview; the UI says so and asks to run the analysis again. `compare_saved_analyses` compares aggregate counts of candidates matched by blocked footprint; it does not compute exact member intersections between runs, and an empty result means "not comparable", not "equal".
Membership relationships are materialised for the top candidates and on demand for others, within a relationship budget of 120,000; when the budget would be exceeded the engine counts are shown and no native membership parity is claimed.
Queries are fixed texts with validated parameters (identifier patterns, enumerations, bounded integers); no query is built from model or user text.
The *witness path* shown with a candidate is an example directed path in the hypothetical variant, verified arc by arc against the original topology. It is not a proof that a complete cut exists and not a safe route.

## 7. Immutability and staleness

The analysis never changes hazards, closed-road flags, asset flags, selection, origin/destination or the share link; only ledger nodes and their relationships are written. Tests snapshot the state before and after (including Relate flags) and require equality.
A run records a scenario fingerprint (hash of territory, dataset version and every active obstacle's geometry and blocked segments). Editing an obstacle increments an epoch: older results are removed from the UI and rejected by the assistant and by evidence queries.
Moving the origin does not invalidate a run (it does not change which segments are blocked).

## 8. Limitations

* The model has no costs, durations, crews, capacities or physical feasibility. Removing an obstacle is a model edit, not a physically executable intervention; results are not operational advice.
* Reachability is to the model's exits on the mapped road graph; it is not verified safety, travel time or traffic.
* "Buildings", "service sites" etc. are mapped OSM/open-data features, not people. Census-zone populations are context, not people isolated.
* Results depend on the territory data version; saved analyses of different dataset versions are not comparable (the comparison query refuses them).
* The native queries prove storage and query parity of the results, not independent geographic validation. Independent validation is the oracle comparison in `tests/` (see the oracle and WASM comparison suites described in `RESILIENCE_BENCHMARK.md`).
* Bounded search, not exhaustive, above 12 active obstacles. Triples and larger sets are not evaluated.
