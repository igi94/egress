# Architecture and executable Relate evidence

The app creates a fresh embedded Relate database per territory. The runtime import sequence is defined in `web/app.js` and uses the packaged, versioned data from `web/data/territories`. Every scenario is evaluated relative to the unobstructed directed graph. A new scenario revision invalidates stale assistant answers and previews.

## Data flow

```mermaid
flowchart TD
 P[Versioned territorial datasets] --> R[Relate WASM graph]
 R --> J[JavaScript directed adjacency and reachability]
 M[Map edits] --> R
 R --> J
 J --> F[Isolation and responder-access flags]
 F --> R
 R --> I[Cypher evidence and distinct counts]
 R --> G[Semantic graph projection]
 I --> A[Assistant / Impact]
 J --> A
 A --> H[Hypothetical preview without mutation]
```

Relate is authoritative for typed connectivity, closures and stored state. JavaScript computes weighted travel time, directed reachability and isolated alternatives over the same graph. The counterfactual engine removes one modeled obstacle or adds one mapped road closure in a temporary set of flags. Other blockers stay active. It does not update the current scenario or the persisted graph state. Distinct asset and zone counts are verified through parameterized Cypher joins.

The compressed Graph view retains meaningful intersections, access endpoints, changes of direction/state, hazards and mapped entities. Contracted directed paths preserve original segment identifiers and membership information. It is not a sample and does not change routing.

## Inspect actual connected facts

Run these queries in a native snapshot using `relate --database databases/villasimius.rl --read-only --mode table '<QUERY>'` (base graph; hazard and closure rows exist only after a scenario is replayed with `scripts/verify_scenarios_native.py`). The same queries are compatible with the live application's graph (via the existing `window.__egress.q` development interface).

### 1. How an obstacle connects to the road network

```cypher
MATCH (h:Hazard)-[:BLOCKS]->(s:ClosureSegment)-[:FROM]->(a:Junction),
      (s)-[:TO]->(b:Junction)
RETURN h.label AS obstacle, s.road AS road,
       s.stable_id AS segment, a.id AS from_node, b.id AS to_node
ORDER BY obstacle, segment
LIMIT 20
```

Each row is a directed segment connected to the specific modeled obstacle that blocks it, including its endpoint IDs. A segment may be blocked by multiple obstacles; counts by obstacle must not be added as distinct closures.

### 2. Which mapped sites lose access?

```cypher
MATCH (a:Asset)
WHERE a.isolated = true
RETURN a.kind AS category, count(DISTINCT a) AS sites
ORDER BY category
```

```cypher
MATCH (a:Asset)-[:ACCESSES]->(j:Junction)<-[:CONTAINS]-(z:CensusBlock)
WHERE a.isolated = true
RETURN z.id AS census_area, count(DISTINCT a) AS linked_sites
ORDER BY linked_sites DESC, census_area
LIMIT 10
```

The second query follows a real three-entity relation, not spatial proximity guessed by an LLM. A site may have multiple links; aggregation is distinct within each census area and should not be summed across areas as unique sites.

### 3. Population context — not isolated people

```cypher
MATCH (z:CensusBlock)-[:CONTAINS]->(j:Junction)
WHERE j.isolated = true
WITH DISTINCT z
RETURN count(z) AS affected_areas, sum(z.population) AS whole_area_population
```

The resident total covers entire affected census zones and their reference year. It is not a count of persons unable to evacuate.

### 4. Provenance attached to the facts

```cypher
MATCH (a:Asset)-[:FROM_SOURCE]->(s:Source)
WHERE a.isolated = true
RETURN s.title AS source, s.license AS license, count(DISTINCT a) AS sites
ORDER BY source
```

```cypher
MATCH (d:Dataset)-[:USES]->(s:Source)
RETURN d.territory_id AS territory, d.version AS version, s.title AS source,
       s.license AS license, s.usage AS usage
ORDER BY source
```

## Agent tools

| Tool | Purpose |
|---|---|
| get_scenario | Current revision, baseline/current routes, exit alternatives, impact and service metrics. |
| graph_evidence | Bounded read-only Cypher evidence, provenance, coverage and data gaps. |
| dependency_evidence | Typed relationships and evidence for a selected entity. |
| compare_restorations | Compare individual active obstacle removals; request a candidate detail for evidence and a witness route. |
| what_if_close | Simulate closing one contiguous named mapped road stretch without mutation. |
| rank_critical_roads | Compare individual additional road closures; return a bounded top list. |

An LLM is optional. Local checks support specific recognized questions, not unrestricted natural-language reasoning. With an OpenAI or Anthropic key, the model receives the current scenario and tool definitions, requests bounded computations, and receives their results. It is instructed to distinguish graph-derived data from modeled outcomes and report unknowns. The response includes inspectable executed evidence. An old answer or preview is invalidated on a scenario change.

## Reproducible showcase

Use Monterosso / Station access cut. Impact (the analysis runs by itself) reports, for buildings, 249 recovered by removing the hypothetical flood, 241 by removing the assumed landslide and 255 by removing both (235 recovered by either); the same values are stored in `databases/analysis/` and checked by `python3 scripts/build_analysis_db.py --verify-only`. On the Assistant, select the obstacle-removal starter and inspect its evidence. Return from the map preview: the original scenario should be unchanged.

## Native analysis database, saved-analysis comparison and shared dependencies

* **Analysis database**: a replay of the browser's Cypher journal into native Relate, reopened read-only and compared with the WASM results (metrics, exact member IDs, 142 named-query results). [`ANALYSIS_DATABASE.md`](ANALYSIS_DATABASE.md).
* **Comparison of saved analyses**: run-scoped native set operations (`cmp_*`, `compare_candidates`) over the membership relationships of two analyses; counts reconcile with each analysis's own totals before anything is shown. [`ANALYSIS_COMPARISON.md`](ANALYSIS_COMPARISON.md).
* **Shared dependencies**: JavaScript finds routes and set logic; Relate re-checks every displayed arc, every shared segment and hazard exposure (`route_segments`, `shared_segments`, `route_hazards`). [`SHARED_DEPENDENCIES.md`](SHARED_DEPENDENCIES.md).

## Safety and scope

Planning only: no live emergency instructions, capacity or traffic modeling, official shelter eligibility, or forecasts. Unavailable data is not zero. OSM/access approximations and census boundaries are documented in the package manifests. All calculations, evidence and links refer to one exact dataset version.
