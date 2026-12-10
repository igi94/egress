# Shared dependencies between road routes and road–rail options

Where: Impact view → route card → **Shared dependencies** (disclosure under the road corridors and the theoretical road–rail option). Opening it also runs the native check in Relate.

## Three levels, never mixed

| Level | Meaning | Source |
|---|---|---|
| **Proven** | The same *modeled physical segment* (same mapped OSM way and same two junctions, either travel direction) lies on both routes. For a road–rail option the road legs before and after the rail stretch are compared with each road route. | Segment identity from the territory graph. Re-checked natively in Relate. |
| **Hypothesis, not proven** | The same mapped road (OSM way) is used on different stretches by two routes that share no modeled segment. | Way ID of the arcs. Shown as a hypothesis only. |
| **Not inferred** | Bridges, tunnels, parallel carriageways, closeness, capacity, rail service. | The road data does not mark them; nothing is derived from proximity. |

`independence_proven` is always `false`. Where nothing is shared the text is: *No shared modeled road segment between the displayed routes. This does not prove independent infrastructure.* The existing corridor rule (distinct physical segments after up to 150 m of common local access) is a search constraint, not proof.

Different mapped ways between the same two junctions are not proven to be the same segment. Where the way ID is missing, only the identical directed arc qualifies. The cartographic grouping and routing search constraint are unchanged. The retained native route fixture predates this stricter query and is historical; the current WASM test executes the stricter query across all three territories.

## What Relate does and what JavaScript does

* JavaScript finds the routes (Dijkstra on the directed graph) and does the set logic (`sharedRoadDependencies` in `web/dependencies.js`).
* Relate then re-checks the same facts on the graph (`verifyRouteDependencies`): 
  1. `route_segments`: every displayed arc exists as `(:Junction {i:u})-[:ROAD {k}]->(:Junction {i:v})` with its stable ID, way, name and length;
  2. `shared_segments`: the arcs of route A that lie on the same junction pair as an arc of route B (`MATCH (p)-[rb:ROAD]-(q) WHERE rb.k IN $bk`), compared with the JavaScript result, for road pairs and for the road legs of the rail option;
  3. `route_hazards`: hazards whose `AFFECTS` relationships touch junctions of two displayed routes (modeled influence, not closure and not damage).
* The result says **Verified in Relate** only if every check agrees. A disagreement is shown as *Not verified* and the list is called unconfirmed.

The same three queries return identical rows on the bundled WASM engine and on the native files (`tests/analysis_db.py`, fixture `tests/fixtures/route_dependency_monterosso.json`, recorded by `scripts/capture_route_dependency.mjs`).

## Real data

Monterosso, landslide scenario, origin at the centre: one road corridor; the road–rail option reaches the station along the same road, sharing **32 modeled segments, 439 m**, so the rail option is shown as a continuation of the road access, not an independent corridor. Verified natively. Paradise and Villasimius sets also agree (`tests/shared_dependencies.mjs`).

## Fixtures (`tests/shared_dependencies.mjs`)

Shared initial access, shared non-initial segment, opposite directions, same road on different stretches (hypothesis only), parallel ways on the same junction pair, nearby but unlinked roads, road–rail access versus a later road leg, no route or one route, and a native reader that disagrees (must report *not verified*). The browser test (`tests/shared_dependencies_browser.mjs`) covers the disclosure at 320, 390 and desktop widths.

## Limits

Only the displayed routes are compared (no combinatorial search, no new simulation). The road model has no bridge or tunnel flags. Rail has no service data. A hazard exposure list is a modeled relation; it says nothing about real closures.
