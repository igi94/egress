<div align="center">

<img src="media/cover.png" alt="Egress — Territorial Resilience Simulator, powered by Relate" width="100%">

# Egress

### Discover hidden territorial dependencies.

A graph-powered territorial resilience simulator.<br>
Explore disaster impacts, uncover shared dependencies and compare hypothetical recovery strategies.

**[Launch interactive demo](https://igi94.github.io/egress/) · [3-minute judge walkthrough](docs/JUDGES_WALKTHROUGH.md) · [Verify Relate in 60 seconds](#verify-relate-in-60-seconds) · [Architecture & Cypher](docs/ARCHITECTURE_AND_QUERIES.md)**

No installation · No account · No API key required for core features

Built for the [Relate by Neo4j Hackathon](https://relate.devpost.com/) · Hackathon Edition 1.0.0 · [Apache-2.0 code license](LICENSE)

</div>

> **Research prototype.** Egress models hypothetical disruptions on real mapped infrastructure. It is not a navigation or emergency-response tool. Its simulations are not scientifically or operationally validated.

## When a road fails, what else fails with it?

Road closures are rarely isolated events. Buildings, hospitals, responders, transport options and whole areas can depend on the same few connections. Two apparently independent routes can share a critical road; removing two obstacles can restore access to many of the same buildings.

Egress makes these relationships visible. Place a fire, flood or closure on a real road network, compare the modeled impact with the baseline, and inspect which hypothetical changes could restore access — with exact members, evidence and Relate queries behind the results.

## Try it in three minutes

| Scenario | What to explore |
|---|---|
| **[Paradise · Camp Fire 2018 — start here](https://igi94.github.io/egress/?t=paradise&scenario=camp-fire)** | Start on the **Map** to explore three diverging road corridors, historically inspired fire locations and a hypothetical smoke footprint. Open **Impact** to compare recovery from Fire 1 and Fire 3, then explore the connected context in **Graph**. |
| **[Monterosso · Station access cut](https://igi94.github.io/egress/?t=monterosso&scenario=combined-disruption)** | Open **Impact**. Compare removing the hypothetical flood and landslide separately and together. Open **Explore result** to inspect the overlap and evidence. |
| **[Villasimius · Sardinia](https://igi94.github.io/egress/?t=villasimius)** | Explore the coastal road network and choose a preset or blank scenario from the scenario library. |

Wait for **Ready** after selecting a scenario. Open **Assistant** and choose a suggested question for a local, evidence-backed answer without an AI key.

[Full walkthrough for judges →](docs/JUDGES_WALKTHROUGH.md)

## Verify Relate in 60 seconds

The persistent Relate stores are in the repository. Open them with the official `relate-db` Python package; no app, server or AI key is needed.

```sh
git clone https://github.com/igi94/egress.git && cd egress
python3 -m venv .venv && .venv/bin/pip install -r scripts/requirements-stores.txt   # relate-db 1.5.0

# 1. Query a native store directly (read-only)
.venv/bin/python -c "import relate; db=relate.connect('databases/villasimius.rl', read_only=True); print(list(db.execute('MATCH (e:Exit)-[:AT]->(j:Junction) RETURN count(e) AS exits')))"
# → [{'exits': 5}]

# 2. Re-run the 26 parity queries on all three territory stores
.venv/bin/python scripts/build_territory_dbs.py --verify-only
# → Read-only verification passed: paradise.rl / villasimius.rl / monterosso.rl

# 3. Ask the saved Monterosso analysis which pair of removals restores the most buildings
.venv/bin/python scripts/query_analysis_db.py --query rank_restoration_pairs --param metric=buildings --param limit=5
# → "recovered": 255, "overlap": 235
```

With the [official `relate` CLI](https://relatedb.ai/docs/get-started/install/) (checked with v1.6.0): `relate --database databases/villasimius.rl --read-only --mode table 'MATCH (e:Exit) RETURN count(e) AS exits'` returns 5. More queries and the full scenario replay (12/12 scenarios, Node.js 22+): [database guide](docs/JUDGES_DATABASES.md).

## Two obstacles. One shared dependency.

A simple example from the hypothetical Monterosso preset shows why adding separate impact estimates can be misleading.

| Hypothetical intervention | Mapped buildings that get a road out of the study area back |
|---|---:|
| Remove flood only | 249 |
| Remove landslide only | 241 |
| Remove both | **255** |
| Buildings recovered by either removal | 235 |

**255, not 490.** The two interventions share 235 members. Egress identifies the overlap, avoids double counting and exposes the underlying evidence. In the Paradise preset, it also identifies buildings that regain access only when both selected obstacles are removed.

<img src="media/screenshots/03-monterosso-road-rail.png" alt="Monterosso scenario: road and rail alternatives and the impact comparison" width="100%">

*Monterosso — hypothetical station access disruption. Counts represent mapped buildings in a model, not people or verified safety.*

## Four views. One connected scenario.

| | |
|---|---|
| **Map — change the scenario** | **Graph — understand the connections** |
| ![Paradise map with route options and smoke footprint](media/screenshots/01-paradise-routes-smoke.png) | ![Paradise connected context graph](media/screenshots/04-connected-context-graph.png) |
| Inspect road and theoretical rail options. Add or edit hazards, directional smoke and assumed persistent flood damage. | Follow relationships between hazards, road segments, buildings, services, exits and sources. |
| **Impact — compare recovery** | **Assistant — investigate the evidence** |
| ![Paradise recovery analysis and evidence dialog](media/screenshots/05-recovery-analysis.png) | ![Monterosso assistant answer with recovery evidence](media/screenshots/06-assistant-evidence.png) |
| Compare baseline and disrupted access, single and paired obstacle removals, overlapping and combined effects. | Ask guided local questions without a key, or connect an optional AI provider for open questions using read-only scenario tools. |

Other capabilities include shareable scenarios, comparisons between saved analyses, shared road dependencies, and a [multimodal infrastructure layer](docs/MULTIMODAL_TRANSPORT.md). Rail routes are theoretical; mapped ports, airports and bus stations do not imply available services.

## Why Relate?

Relate is the embedded graph database that connects the simulation's entities and preserves its evidence. It is not just a visualization layer.

- **Connected context:** roads, closures, hazards, assets, exits, census areas and provenance are stored as typed entities and relationships.
- **Analysis ledger:** each run records hypothetical actions, candidates, metrics and exact member sets. Named Cypher queries return distinct counts, evidence and comparisons across saved analyses.
- **Inspectable results:** users can inspect relevant paths and members, copy executed queries with parameters and preview hypothetical changes without mutating the scenario.
- **Native portability:** three native territory databases and one complete analysis database are included as `.rl` files for independent inspection.

**Relate mode: single file.** Each territory is a self-contained graph, so it ships as one `.rl` file: `databases/paradise.rl`, `databases/villasimius.rl` and `databases/monterosso.rl`, plus one saved Monterosso analysis in `databases/analysis/monterosso-combined-disruption.rl`. These files can be opened read-only with the official `relate-db` Python package, without the app, a server or an AI key ([how to check them](docs/JUDGES_DATABASES.md)). In the browser, the same graph is rebuilt in memory with Relate WebAssembly and checked against these files on 26 parity queries per territory.

```mermaid
flowchart LR
 H[Hazard] -->|BLOCKS| S[Closure segment]
 S -->|FROM / TO| J[Junction]
 J -->|ROAD| J2[Junction]
 E[Model exit] -->|AT| J2
 A[Building or service] -->|ACCESSES| J
 Z[Census block] -->|CONTAINS| J
 A -->|FROM_SOURCE| P[Source]
```

JavaScript computes directed shortest paths, reachability and set algebra. Relate WASM stores and queries the graph, analysis memberships and evidence directly in the browser. No weighted path search is claimed to run in Cypher.

**[Architecture & named Cypher queries](docs/ARCHITECTURE_AND_QUERIES.md) · [Resilience method](docs/RESILIENCE_METHOD.md) · [Native analysis database](docs/ANALYSIS_DATABASE.md)**

## Three real territories

| Territory | Road network | Road junctions | Mapped sites | Roads out of the study area |
|---|---:|---:|---:|---:|
| Paradise, California (US) | 933 km | 31,758 | 1,611 | 8 |
| Villasimius, Sardinia (IT) | 263 km | 8,153 | 3,702 | 5 |
| Monterosso al Mare, Liguria (IT) | 287 km | 20,101 | 1,155 | 10 |

Road length counts each stretch between junctions once, whatever the direction of travel. A road out is where a mapped road crosses the study-area boundary.

Each territory has three presets and a blank scenario. Historically inspired presets and hypothetical scenarios are simplified models, not reconstructions or forecasts.

<img src="media/screenshots/02-villasimius-fire-coast.png" alt="Villasimius coastal fire scenario" width="100%">

*Villasimius — Punta Molentis fire scenario. [Screenshot provenance and attribution](media/README.md).*

## Reproducible, not just a demo

The [December 9 release checks](docs/RELEASE_CHECKS.md) document:

- **12/12 scenarios** verified against native Relate.
- **26 parity queries** per territory database, covering the base graph and transport layer.
- **150 seeded graphs** tested on the real WASM engine against an independent oracle: 26,170 exact comparisons, zero mismatches.
- Browser suites passed on headless Chromium and Playwright WebKit. Physical iPhones and Safari itself were not tested.

[Release checks](docs/RELEASE_CHECKS.md) · [Benchmark protocol & results](docs/RESILIENCE_BENCHMARK.md) · [Database verification guide](docs/JUDGES_DATABASES.md)

## Run locally

Requires Python 3 and a modern browser with WebAssembly and WebGL. The optional online basemap and optional AI providers need network access.

```sh
git clone https://github.com/igi94/egress.git
cd egress
python3 -m http.server 8000 --directory web
```

Open <http://localhost:8000>. No database server, map token or AI key is required for core features.

## Technical reference

<details>
<summary><strong>Architecture</strong></summary>

```mermaid
flowchart TB
 D[web/data: roads, sites, census, sources] --> A[App logic]
 A <-->|directed shortest paths and reachability| JS[JavaScript routing]
 A -->|Cypher writes: entities, closures, flags, analyses| R[(Relate WASM)]
 R -->|connected context, distinct counts, evidence| A
 A --> UI[Map, Graph, Impact, Assistant]
 AI[Optional OpenAI or Anthropic API] <-->|read-only tools| A
 R -.->|statements replayed offline| N[(databases: native .rl files)]
```

**What computes what.** Routing and reachability are JavaScript. Relate stores relationships and evidence and answers queries about them; no weighted path search runs in Cypher. The map is drawn on Canvas and the graph with Sigma.

More: [Architecture and queries](docs/ARCHITECTURE_AND_QUERIES.md) · [Resilience method](docs/RESILIENCE_METHOD.md).

</details>

<details>
<summary><strong>Native Relate databases and verification</strong></summary>

`databases/` holds one native Relate file per territory (base graph and transport layer), each reopened read-only and compared with the in-browser engine on 26 parity queries (22 base graph, 4 transport). `databases/analysis/` holds one complete Monterosso analysis. The 12 scenarios (blank included) are replayed on copies of the base files and checked for equivalence.

```sh
python3 -m venv .venv && .venv/bin/pip install -r scripts/requirements-stores.txt
.venv/bin/python scripts/build_territory_dbs.py --verify-only
.venv/bin/python scripts/build_analysis_db.py --verify-only
.venv/bin/python scripts/verify_scenarios_native.py     # needs Node.js 22+
```

The browser does not load these files; it rebuilds the graph from `web/data`. See the [judges' database guide](docs/JUDGES_DATABASES.md).

</details>

<details>
<summary><strong>Optional AI configuration and key handling</strong></summary>

Without a key, the assistant answers a fixed set of suggested questions locally (for example *Which two obstacles restore the most building access when removed?*, shown when the scenario has two or more obstacles). For open questions, open the settings icon beside the message field, choose OpenAI (GPT-6 Luna, `gpt-6-luna`) or Anthropic (Claude Haiku 5.5, `claude-haiku-5-5`) and enter your own key.

Keys stay in the browser tab session and are sent only to their provider, with your question and scenario data. This is a static demo, not a credential vault: use a restricted, temporary key. Anthropic browser access may be blocked by organisation policy. Tables and charts are built from executed tool results, not from numbers written by the model; the model's own prose can still contain mistakes, so check it against the table and the listed evidence.

Both providers were checked with real keys on 2026-12-09 on the Monterosso preset "Station access cut": each answered with the engine's numbers (249, 241 and 255 buildings, overlap 235) and a table built from the tool results. Details: [release checks](docs/RELEASE_CHECKS.md).

</details>

<details>
<summary><strong>Tests and benchmarks</strong></summary>

Node.js 22+. Run from the repository root:

```sh
node tests/routing.cjs
python3 tests/validate_data.py
node tests/relate_capabilities.mjs
node tests/road_projection.mjs
node tests/graph_projection_data.mjs
node tests/assistant.mjs
node tests/assistant_resilience.mjs
node tests/resilience_unit.mjs          # set algebra vs an independent oracle
node tests/resilience_store.mjs         # Relate ledger on the bare engine
node tests/resilience_wasm.mjs          # production engine vs oracle on 150 seeded graphs
node tests/wasm_all.mjs                 # all three territories
DEPENDENCY_FIXTURE=1 node tests/wasm.mjs
node tests/transport_unit.mjs
for t in paradise villasimius monterosso; do TERRITORY=$t node tests/transport.mjs; done
python3 -m unittest tests/test_pipeline.py
# Browser tests: playwright-core plus a Chrome or Chromium executable
PW_DIR=/path/to/node_modules/playwright-core CHROME_PATH=/path/to/chrome node tests/browser.mjs
```

The other browser suites (`tests/*_browser.mjs`, `tests/browser_multimodal.mjs`, `tests/browser_basemap.mjs`) take the same variables. Assistant tests use mocked provider replies; the live-key check is manual. Results of the full run on this release: [release checks](docs/RELEASE_CHECKS.md). Benchmarks: `node tests/resilience_benchmark.mjs --reps=3` ([protocol and results](docs/RESILIENCE_BENCHMARK.md)).

</details>

<details>
<summary><strong>Data sources and rebuilding the territories</strong></summary>

`src/pipeline/` rebuilds the territory packages from documented sources. Large raw inputs are not included. See [Data pipeline](docs/DATA_PIPELINE.md), [Basemap](docs/BASEMAP.md) and [Data licenses](DATA_LICENSES.md).

</details>

## Limitations

- Model edits, not physically executable interventions: no costs, repair times or capacities.
- Free-flow speeds only. No traffic, no changing fire or flood propagation, no responder availability, no real-time data.
- Smoke is a hypothetical route-cost weight and flood damage an assumed closure; neither is a prediction.
- Sites are attached to the geometrically nearest road; OpenStreetMap completeness varies.
- A "road out" (model exit) is a road crossing the study-area boundary, not an official shelter or evacuation point.
- Census population is the total of whole affected areas, not people isolated.
- Above 12 active obstacles the pair search is bounded and labelled "not exhaustive".
- The automated suites do not run on physical phones or real Safari; browser checks use Playwright Chromium and WebKit.
- The assistant's prose is model-generated: numbers in its tables come from tool results, but the text can misquote names or identifiers.

## Credits and licensing

Code: [Apache-2.0](LICENSE), © 2026 igi94. Data keeps its own licences: see [DATA_LICENSES.md](DATA_LICENSES.md). Road and site data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL 1.0.

Built with [Relate by Neo4j](https://relatedb.ai/), MapLibre GL JS, Graphology and Sigma, plain JavaScript and Python.

**AI tools used.** Claude Code and ChatGPT/Codex assisted with implementation, research, testing and interface iteration. The project owner directed and reviewed the design decisions.
