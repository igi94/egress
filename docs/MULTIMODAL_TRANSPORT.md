# Multimodal transport, rail alternatives and route exposure

Egress is a territorial resilience and dependency analysis platform. Its simulations are intended for exploratory analysis and hypothetical scenario assessment, not for operational emergency response or real-world evacuation decisions.

## Data

`web/data/territories/<id>/transport.json` (built by `src/pipeline/extract_transport.py` + `build_transport.py` from the same OpenStreetMap extracts as the roads, ODbL 1.0). Contents: transport sites (`mode` rail | water | air | bus), a rail graph and display lines (ferry routes, piers, quays, runways).

| Mode | OSM objects | Kinds |
|---|---|---|
| Rail | `railway=station\|halt`, `public_transport=station`+`train=yes`; lines `railway=rail\|light_rail\|narrow_gauge` not disused/abandoned/construction/proposed | rail_station, rail_halt |
| Water | `amenity=ferry_terminal`, `harbour=yes`/`landuse=harbour`, `leisure=marina` | ferry_terminal, harbour, marina |
| Air | `aeroway=aerodrome\|heliport\|helipad` (runways drawn) | aerodrome, heliport, helipad |
| Bus | `amenity=bus_station` | bus_station |

Rules: records for one place are merged (station node inside its area, marina plus terminal, helipad inside an aerodrome), keeping all OSM ids. Road access uses the asset method with a 150 m limit (outline vertices for areas). Stations snap to the nearest *through-line* rail node of each track within 150 m (double track = two nodes). Yard, siding, spur and industrial/military/tourism/test edges are *auxiliary*: drawn, never counted as continuity. Ferry route ways are kept only if an end lies within 400 m of a mapped water site. Names are never invented (the UI shows "Unnamed ferry terminal").

Snapshot (OSM extracts as downloaded 2026-12-06):

| Territory | Rail km (through) | Stations/halts | Water sites | Air sites | Bus stations |
|---|---|---|---|---|---|
| Monterosso | 51.7 km mapped (467 of 717 edges tunnel, 19 bridge) | 8 | 10 | 1 helipad | 1 |
| Villasimius | none mapped | 0 | 1 | 1 helipad | 0 |
| Paradise | 5.5 km (freight canyon line, no station mapped) | 0 | 1 marina | 1 aerodrome + 2 helipads | 0 |

Counts and linking quality per territory are in `quality.json` under `transport`.

## What is evaluated (theoretical availability only)

For every site and scenario (`web/transport.js`, pure and unit tested):

1. **Interference**: is the site inside a modeled fire or closed-area shape; which rail edges intersect a modeled shape (circle or Bézier). Road closures do not cut rail. A tunnel is not assumed protected.
2. **Continuity**: can the station's through-line reach a study-area boundary node (a "rail exit") without using a cut edge; compared with the no-hazard baseline.
3. **Road access**: with a position set, travel time by road to the site's access nodes (the existing directed Dijkstra; no change to the simulation).

Resulting status: `exposed`, `interrupted` (line cut), `possible` (outside hazards, line continuous, road access found), `line_clear_no_road` (outside hazards and line continuous, but no modeled road access from the position), `not_evaluated` (no position), `no_through_line`. Only `possible` counts as an alternative. `line_clear_no_road` is reported separately and is *not* assumed reachable: last-mile access on foot is not modeled. **Service status is always unknown**: no timetable, capacity, vehicle or permission is in the data. Wording in Impact and Assistant says "not affected by the modeled hazards", never "safe".

Monterosso, earlier "Flood of 2011" preset (kept as the fixture `legacyFlood` in `tests/preset_fixtures.mjs` and checked by `tests/transport.mjs`; the shipped preset has since changed): with the position inside the 350 m modeled area there are 0 road exits; the station is inside the area, 65 rail edges are cut, and Vernazza, Corniglia, Riomaggiore, Levanto and others are outside the area with continuous lines but no modeled road access (reported as `line_clear_no_road`). With a position outside the area, nearby stations are `possible`. The scenario is a 350 m circle, not an observed flood footprint.

## Route exposure on the Map (display only)

The simulation is unchanged. `leastExposurePath` runs only to draw something when no hazard-free route exists. States: **unaffected**, **alternative** (rerouted; the normal route is a light dashed line), **exposed_only** (hot-pink route, hazard-crossing stretches dashed white, banner with exposed metres, never called safe) and **no_path**. A position inside a hazard is always `exposed_only` or `no_path`, because blocked nodes are hard exclusions; the previous grey dashed line was the unconstrained normal route.

### Least-exposure path: weighted by segment length (revision)

The first version minimised the **number** of blocked segments (a fixed penalty per segment), so a path crossing two long blocked segments could beat one crossing three short ones, and the banner reported the whole length of every touched segment as "exposed". It now weighs **lengths**. The exact criterion, per directed segment, is:

`cost = travel seconds + 1000 × (exposed_m + closed_m)`

where, for a blocked or closed segment, `exposed_m` is the part inside a modeled hazard shape and `closed_m` is the remaining part of the same segment. Their sum is the **full length of the blocked or closed segment**; a segment that is not blocked or closed adds only its travel time. With 1000 s per metre the length of affected segments dominates travel time, which mainly separates paths with similar affected length (it is a weighted sum, not a strict two-level ordering). Consequently the search minimises metres of affected segments, **not only the metres geometrically inside a shape**: a metre of a blocked segment outside the shape weighs the same as a metre inside it. The split below is used for reporting.

| Field | Meaning |
|---|---|
| `exposed_m` | length of the segment chord that lies inside a modeled fire/zone shape (exact clipping; the shape's outline counts as inside; overlapping shapes counted once) |
| `closed_m` | the rest of each blocked or closed segment, outside every shape (all of it for a closed road with no shape over it) |
| `involved_m` | full length of all affected segments on the path = `exposed_m + closed_m` up to rounding; this is what the search weighs (and what the old banner called "exposed") |
| `length_m` | total path length |

The banner says "N m of the L m path lie inside a modeled hazard" and adds ", plus M m on closed or blocked road segments" only when `closed_m > 0`. This is display only; the road simulation, blocking and reachability are unchanged. On Monterosso Flood 2011 with the default position the path crosses 241 m inside the flood circle plus 54 m of blocked segments (294 m involved) over 18,157 m.

### "No route to the destination" versus "no route to the exits"

`route_assessment.target` is `destination` when a destination flag is set and `exits` otherwise. With `exposed_only` the text is "No route to the selected destination avoids the modeled hazards…" or "No route to any model exit avoids the modeled hazards…"; with `no_path` it is "The selected destination cannot be reached from your position, even ignoring the modeled hazards." or "No model exit can be reached from your position, even ignoring the modeled hazards." The route explanation uses the same distinction.

### Tangent and coincident geometry

Hazard shapes are treated as closed sets. A point on the outline is inside; a segment that only touches a circle (tangent) or a polygon corner, ends exactly on the outline, or lies along a polygon side counts as intersecting; the same closed-set test now also builds the road footprint of a custom polygon (`polygonFootprint`). Tolerance is 1e-9 m on parameters and 1e-7 relative on collinearity. `tests/transport_unit.mjs` has dedicated cases (tangent, 1 cm outside, collinear side, corner touch, shared endpoint, collinear disjoint, union of overlapping shapes, rail edges coincident with a side). Road regression after the change is identical: Paradise 1108/2149/1780, Villasimius 30/104/199, Monterosso 262/174/207 isolated nodes.

### Impact list

Every mapped item is listed in Impact. Exposed and interrupted items are always visible first; up to five rows per mode are shown, the remainder sit under "Show N more of M mapped" (a collapsed `<details>`, nothing is dropped; the earlier 5-row and 40-item caps could hide exposed items). `scenarioInformation().transport.items` is no longer truncated.

## Relate and queries

See `docs/JUDGES_DATABASES.md`. Assistant tool `transport_alternatives`, graph evidence views `transport` and `rail_cuts`, and graph/detail kind `transport`.

## Limits

OSM completeness varies; relation-only routes are not read; no pedestrian network; rail continuity is topological and says nothing about running services; marinas and excursion-boat landings are not ferries for evacuation unless a service exists; CARTO dark tiles need network access and their terms apply.


## Theoretical road–rail route options
The map shows the existing blue road route and, when available, a second labeled theoretical road–rail path. Road access for that option is dashed mint; physical rail is solid mint and station transfers dotted amber. The route crosses only mapped ROAD, ROAD_ACCESS, ON_RAIL and RAIL links; a transfer is an approximate geometric chord and cannot cross a modeled hazard area. The rail search is ranked by mapped distance, requires an actual through-line segment and, for an explicit road destination, a different alighting station with directed road access to the destination. With no destination, the candidate can end at the modeled rail boundary, or use rail and then a road exit if no road-only route exists. No schedules, operating times, capacity, permission or vehicle availability are modeled. Ports, airports and bus stations remain access candidates, not invented onward paths. Road isolation metrics and native road-route parity remain road-only; the mixed path is a derived in-memory projection of the existing infrastructure and its scenario state. The map uses a compact top status control to open Impact instead of a large warning overlay. Pink blocked-road geometry is only shown when no road or rail option is found. Graph includes the rail topology, station access and hazard interruptions.


### Simultaneous road options
The Map may show up to three distinct modeled road corridors and one separately labelled theoretical road–rail path. Road 1 remains the existing risk-weighted road result. A candidate may share only the same initial physical road segments, up to 150 m of local access; any later shared physical segment, including reverse traversal or rejoining, disqualifies it. After each accepted route the greedy search hard-excludes its non-local physical segments and searches again. This deliberately conservative, non-exhaustive rule can return just one corridor and does not establish independent bridges, parallel road exposure, or real-world safety. Impact and Assistant report the same results. Rail road-leg overlaps are reported separately (including boarding access); a rail continuation sharing road access is not counted as another road corridor. All original road-only counts, primary route and persistent database parity remain unchanged. No onward water, air or bus paths are inferred from terminal locations alone.


### Flood obstacle
Flood is a distinct modeled area hazard with its own map symbol and blue footprint. Circle and custom shapes use the existing area-closure geometry for road junctions, road segments, rail segments, station transfers and mapped infrastructure. The historical Monterosso flood preset's legacy zone is interpreted as Flood when the snapshot is loaded, without changing its original checksummed data, provenance, center or 350 m radius. The footprint remains illustrative; no hydrological modelling, flood depth, water velocity, duration or observed inundation boundary is inferred. New shared scenarios preserve the flood type.


### Route readability
The three road options are blue, lilac and amber. The theoretical road–rail option is mint, including dashed road access and dotted station transfers; a blocked fallback is dashed pink. Shared physical road segments use parallel screen-space lanes, including mixed-route access legs. The offset is measured in CSS pixels and never changes geographic coordinates, route times, road closures or Relate data. Numbered labels use the same color and a small leader line; selecting a label highlights its route without moving the origin. Closely packed roads remain geographically accurate in the model; the lane offsets are purely cartographic.

Graph uses the same route palette as Map (blue, lilac, amber, mint). The projection keeps route membership boundaries when contracting roads. Shared route strokes are nested visual overlays, not additional logical ROAD edges; their original road membership remains selectable. The graph legend and stretch details identify route numbers and rail access. The original Relate graph and routing are unchanged.
