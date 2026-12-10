# Judges' walkthrough: resilience analysis in about three minutes

**[Launch Egress on GitHub Pages](https://igi94.github.io/egress/)** — no installation, account or API key is needed for this walkthrough. The online basemap is optional; the analysis runs in your browser.

For an offline/local checkout, run `python3 -m http.server 8000 --directory web` from the repository root and use `http://localhost:8000/` in place of `https://igi94.github.io/egress/`.

## 1. A real combined effect (Paradise, preset "Camp Fire")

1. Open <https://igi94.github.io/egress/?t=paradise&scenario=camp-fire> and wait for **Ready**.
2. Go to **Impact**. The resilience analysis runs by itself when the scenario has obstacles; on this Mac in headless Chrome the first result card appeared about two seconds after **Ready**.
3. The top card answers, for buildings, which removal recovers the most mapped buildings (a hypothetical edit; the scenario is not changed): **if Fire 1 and Fire 3 were both removed, 131 buildings regain a road out of the study area, 109 would still lack one, and 9 regain it only when both are removed**; Fire 1 alone gives +55, Fire 3 alone +72. Fire labels are numbered as in a freshly opened preset.
4. Open **Compare other measures & options**. **Measure** switches between road junctions, buildings, service sites, responder, healthcare, food and fuel access and census zones; a measure the territory cannot support says **Unavailable**, not 0. **Compare** switches between removing one obstacle, removing two and **Combined disruption**. In Combined disruption the top pair is again Fire 1 + Fire 3, now read the other way: with the other four fires fixed as background, Fire 1 alone adds 59 lost buildings, Fire 3 alone 76, both 131, and **5 buildings lose access only when both are active** (59 + 76 − 9 + 5 = 131, with an overlap of 9 stated rather than double counted).
5. Press **Explore result**. *Result details* shows how the obstacles connect to the result (obstacles, blocked roads, access roads, the five buildings), the members (*All additional losses (131)*, *Only together (5)*) and, under **Technical evidence & sources**, example directed paths, blocked junctions and the native Relate queries that were executed, each with **Copy query with parameters**.
6. Press **Preview on map**: the Map shows the candidate as a hypothetical overlay; closing the preview returns to the result details. The scenario, share link and Relate flags are unchanged (tested).

## 2. Overlapping restoration (Monterosso, preset "Station access cut")

<https://igi94.github.io/egress/?t=monterosso&scenario=combined-disruption> → Impact. The card reads: if both obstacles were removed, 255 buildings regain a road out of the study area; removing the hypothetical flood alone recovers 249, removing the assumed landslide alone 241. The total is 255, not 490, because **235 buildings come back with either removal**, and the card says so. This is the case where adding two single results would be wrong.

## 3. Assistant without a key

Open **Assistant** and choose one of the suggested questions, for example *Which two obstacles restore the most building access when removed?* or *Do these obstacles have combined effects?* Without a key the assistant answers only these fixed questions; free text needs an OpenAI or Anthropic key. The reply shows the engine's numbers, states that the edit is hypothetical, offers a map preview, and lists the evidence. With a key the same tools are available to the model; tables and charts are built from tool results, not from numbers the model writes.

## 4. What is computed where

JavaScript: directed reachability on the original road topology and exact set algebra (tested against an independent oracle on 150 random graphs and fixtures). Relate: the stored analysis ledger and every distinct count, member list, blocked-segment list and cross-analysis comparison shown in Evidence. Relate is not presented as the reachability algorithm. See [Resilience method](RESILIENCE_METHOD.md).

## 5. Verify it yourself

```sh
node tests/resilience_unit.mjs && node tests/resilience_store.mjs && node tests/resilience_wasm.mjs && node tests/assistant_resilience.mjs
node tests/resilience_benchmark.mjs --reps=3
```

Results, protocol and machine: [Resilience benchmark](RESILIENCE_BENCHMARK.md).

## 6. Native analysis database, comparison and shared dependencies

* **A complete analysis in a native `.rl` file, no Egress needed.** `databases/analysis/monterosso-combined-disruption.rl` holds the Monterosso *Station access cut* analysis (candidates, actions, metrics, relations, exact members, sources). Reopen it read-only and compare it with the WASM results: `python3 scripts/build_analysis_db.py --verify-only`. Ask questions: `python3 scripts/query_analysis_db.py --list` and the examples in [Analysis database](ANALYSIS_DATABASE.md) (255 buildings regained by removing both obstacles, 235 of them also regained by either single removal).
* **Compare two analyses.** Impact → Resilience → *Recent analyses*: let the analysis run, change the obstacles (it reruns by itself), then pick both runs and *Compare members*. See [Analysis comparison](ANALYSIS_COMPARISON.md).
* **Shared dependencies.** Set a position (Monterosso, landslide), Impact → route card → *Shared dependencies*: what the road and the rail option provably share, what is only a hypothesis, and the native Relate check. See [Shared dependencies](SHARED_DEPENDENCIES.md).

```sh
node tests/analysis_compare.mjs && node tests/analysis_compare_wasm.mjs && node tests/shared_dependencies.mjs
python3 tests/analysis_db.py
```

## Limits to keep in mind

Model edits, not physically executable interventions; no costs, times or capacities; counts are mapped features, not people; reachability to model exits is not verified safety; above 12 obstacles the search is bounded and labelled "not exhaustive"; real Safari/iOS devices were not tested (Playwright WebKit and Chromium were).
