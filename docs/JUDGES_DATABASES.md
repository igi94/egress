# How to open and query the persistent Relate databases

Three native [Relate](https://relatedb.ai) stores, one per territory, are in [`databases/`](../databases): `paradise.rl`, `villasimius.rl`, `monterosso.rl`. Each holds the complete base graph Egress uses: directed road network, exits, mapped buildings and services, census zones, data sources and context metrics, with provenance edges. No server and no network are needed.

**What they are not.** They are not loaded by the web app (the browser build of Relate cannot open `.rl` files). The web app rebuilds the identical graph in memory from the JSON in `web/data`; a test proves the two agree. Scenario state (hazards, closed segments, isolation flags, routes) is created at run time, so these files represent the `blank` scenario. Treat them as read-only.

## 1. Open them

Official Python package (pinned to the version used to build them):

```sh
python3 -m venv .venv && .venv/bin/pip install relate-db==1.5.0
.venv/bin/python - <<'PY'
import relate
db = relate.connect("databases/villasimius.rl", read_only=True)   # read_only: no write, no checkpoint
for row in db.execute("MATCH (j:Junction) RETURN count(j) AS junctions"):
    print(row["junctions"])        # 8153
PY
```

Official CLI (separate install from [relatedb.ai/docs/get-started/install](https://relatedb.ai/docs/get-started/install/)). Checked by the author on 2026-12-10 on macOS (arm64) with the official installer, which verifies the release signature; it installed **relate v1.6.0**:

```sh
curl -sSfL https://relatedb.ai/install.sh | bash
export PATH="$HOME/.local/bin:$PATH"
relate --database databases/villasimius.rl --read-only --mode table 'MATCH (e:Exit) RETURN count(e) AS exits'
# exits: 5
relate --database databases/monterosso.rl --read-only --mode table 'MATCH (j:Junction) RETURN count(j) AS junctions'
# junctions: 20101
```

The files were written with `relate-db` 1.5.0, the version the web app vendors and the verification scripts pin; the 1.6.0 CLI opens them read-only and returns the same counts. The scripted checks below require the pinned 1.5.0 Python package.

To check you have the intended bytes: `shasum -a 256 databases/*.rl` and compare with `databases/index.json`; `python scripts/build_territory_dbs.py --verify-only` re-runs 26 read-only parity queries per file (22 on the base graph, 4 on the transport layer).

## 2. Model

Nodes: `Junction` (id, lat, lon, i), `Exit`, `Asset` (kind, name, building, service, source_id, zone_id), `CensusBlock` (population, reference_year), `Source` (title, publisher, licence, attribution…), `Dataset`, `ContextMetric`, `ContextLayer`, `DataGap`.
Relationships: `(Junction)-[:ROAD {stable_id, way_id, highway, name, length, time}]->(Junction)`, `(Exit)-[:AT]->(Junction)`, `(Asset)-[:ACCESSES {method, metres, confidence}]->(Junction)`, `(CensusBlock)-[:CONTAINS]->(Junction)`, `(CensusBlock)-[:CONTAINS_ASSET]->(Asset)`, `(Dataset)-[:USES]->(Source)`, `(Asset|CensusBlock|ContextMetric)-[:FROM_SOURCE]->(Source)`, `(Dataset)-[:HAS_METRIC|HAS_LAYER|HAS_GAP]->(…)`. Counts and property lists per file: [`reports/schema.json`](../reports/schema.json).

Transport (added in the multimodal update): `TransportNode` (id, mode `rail|water|air|bus`, kind, name, road_links, source_id, status, exposed, alternative, road_access, road_minutes, rail_continues), `RailNode` (i, id, lat, lon, boundary), `(RailNode)-[:RAIL {k, length, tunnel, bridge, auxiliary, blocked}]->(RailNode)`, `(TransportNode)-[:ROAD_ACCESS {method, metres, confidence}]->(Junction)`, `(TransportNode)-[:ON_RAIL]->(RailNode)`, `(TransportNode)-[:MAPPED_AS]->(Asset)`, `(Dataset)-[:HAS_TRANSPORT]->(TransportNode)`, `(TransportNode)-[:FROM_SOURCE]->(Source)`. In the blank-scenario files the dynamic fields hold their baseline values; a scenario sets `exposed`, `alternative`, `RAIL.blocked` and adds `(Hazard)-[:EXPOSES]->(TransportNode)` and `(Hazard)-[:INTERRUPTS]->(RailNode)`. These are mapped infrastructure, never service data.

## 3. Queries that answer real questions

```cypher
// What is in this database, and from which dataset version?
MATCH (d:Dataset) RETURN d.territory_id, d.version, d.population_year;

// Where can people leave the area?
MATCH (e:Exit)-[:AT]->(j:Junction) RETURN e.name AS road, e.side, j.lat, j.lon ORDER BY road;

// Which road types make up the network?
MATCH ()-[r:ROAD]->() RETURN r.highway AS type, count(r) AS directed_segments, round(sum(r.length)/1000) AS km ORDER BY km DESC;

// Mapped critical services and how they connect to the road graph (provenance and confidence included)
MATCH (a:Asset)-[x:ACCESSES]->(j:Junction) WHERE a.service = true
RETURN a.kind AS kind, a.name AS name, x.method AS method, x.metres AS metres, x.confidence AS confidence ORDER BY kind, name LIMIT 20;

// Resident population of the census zones, and the asset counts inside each
MATCH (z:CensusBlock)-[:CONTAINS_ASSET]->(a:Asset)
RETURN z.id AS zone, z.population AS residents, count(a) AS mapped_assets ORDER BY residents DESC LIMIT 10;

// Where does each kind of data come from, and under which licence?
MATCH (d:Dataset)-[:USES]->(s:Source) RETURN s.title, s.license, s.attribution, s.usage ORDER BY s.title;
MATCH (a:Asset)-[:FROM_SOURCE]->(s:Source) RETURN s.id AS source, count(a) AS assets ORDER BY assets DESC;

// Mapped rail stations, how many rail nodes each is attached to (double track = 2), and their road access
MATCH (t:TransportNode {kind:'rail_station'})-[:ON_RAIL]->(r:RailNode)
RETURN t.name AS station, count(r) AS rail_nodes ORDER BY station;
MATCH (t:TransportNode)-[a:ROAD_ACCESS]->(j:Junction) RETURN t.mode AS mode, t.kind AS kind, t.name AS name, a.metres AS metres ORDER BY mode, name;

// Rail line length and tunnel share (through lines only; yard/siding/spur are auxiliary)
MATCH ()-[r:RAIL]->() WHERE r.auxiliary = false
RETURN count(r) AS edges, round(sum(r.length)/1000) AS km, sum(CASE WHEN r.tunnel THEN 1 ELSE 0 END) AS tunnel_edges;

// After applying a scenario to a copy: stations outside every hazard whose line to the study-area boundary is not cut
MATCH (t:TransportNode {kind:'rail_station'}) WHERE t.exposed = false AND t.rail_continues = 'yes' RETURN t.name;

// What the authors did NOT acquire (explicit data gaps)
MATCH (d:Dataset)-[:HAS_GAP]->(g:DataGap) RETURN g.item, g.capability, g.reason;

// Multi-hop: how many junctions can drive to each exit within 6 road segments (against the one-way direction rules)
MATCH (e:Exit)-[:AT]->(x:Junction)<-[:ROAD*1..6]-(j:Junction)
RETURN e.name AS exit, count(DISTINCT j) AS junctions_within_6_segments ORDER BY junctions_within_6_segments DESC;
```

## 3b. A complete analysis inside a native file

The three files above are base territory graphs. A fourth file, `databases/analysis/monterosso-combined-disruption.rl`, additionally holds one complete resilience analysis with its exact members and scenario state, queryable without the app. Opening, parameters, the 31 named queries and verified outputs: [`ANALYSIS_DATABASE.md`](ANALYSIS_DATABASE.md).

```sh
python3 scripts/query_analysis_db.py --query rank_restoration_pairs --param metric=buildings --param limit=5
```

## 4. Reproduce the scenario results

```sh
.venv/bin/python scripts/verify_scenarios_native.py       # needs Node 22+; 12 scenarios, ~3 min
```

For every territory and scenario this copies the `.rl`, replays the scenario statements natively, compares 26 queries with the browser engine's answers, recomputes isolation independently with a Python graph search, and checks the original file's SHA-256 is unchanged. Results from the author's run: [`reports/scenario_equivalence.json`](../reports/scenario_equivalence.json).

Limits worth knowing: the data are modelled approximations (OpenStreetMap completeness varies, speeds can be defaults, population is census-zone total, not people trapped); see each territory's `sources.json` and `context.json` data gaps. Licences: [`DATA_LICENSES.md`](../DATA_LICENSES.md); the OpenStreetMap-derived content is ODbL, © OpenStreetMap contributors.
