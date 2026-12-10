# Data pipeline and territory package format

This file describes the pipeline in `src/pipeline/` that builds the shipped territory packages in `web/data`.

## Rebuilding a territory

Raw inputs live in `data/raw/` and intermediate files in `data/work/` (both git-ignored, several GB). Python dependencies live in a local virtualenv:

```sh
python3 -m venv .venv && .venv/bin/pip install pyshp pyproj shapely numpy requests osmium openpyxl pillow
# raw inputs (see sources.json for licences)
mkdir -p data/raw/osm && cd data/raw/osm
curl -LO https://download.geofabrik.de/north-america/us/california/norcal-latest.osm.pbf   # Paradise
curl -LO https://download.geofabrik.de/europe/italy/isole-latest.osm.pbf                   # Villasimius
curl -LO https://download.geofabrik.de/europe/italy/nord-ovest-latest.osm.pbf              # Monterosso
cd ../.. && mkdir -p raw/istat raw/nist && cd raw/istat
for r in R07_21 R20_21; do curl -LO https://www.istat.it/storage/cartografia/basi_territoriali/2021/$r.zip; unzip -o $r.zip -d $r; done
cd ../nist && curl -L -o fire_spread.xlsx "https://data.nist.gov/od/ds/mds2-2954/NIST%20TN%202135%20Appendix%20F%20Fire%20Spread%20Data.xlsx"
cd ../../..
# per territory: extract once (slow, minutes), then build (seconds)
.venv/bin/python src/pipeline/extract_osm.py villasimius data/raw/osm/isole-latest.osm.pbf data/work/villasimius.extract.json
cd src/pipeline && ../../.venv/bin/python build_territory.py villasimius
```

Paradise population is fetched from TIGERweb by `build_territory.py` and cached under `data/raw/census/`. `nist_camp_fire.py <xlsx> 07:45 08:30` prints the clusters used by the Camp Fire preset. `preview.py <territory>` renders `data/work/<territory>.png` (roads, assets, exits, bounds) for manual review; `probe.py <territory>` evaluates scenarios in Python with the same semantics as the app (it agreed with the browser on every preset).

Territory bounds and per-territory choices are in `src/pipeline/territories.json`; provenance records in `src/pipeline/sources.json`; scenario sources in `src/pipeline/scenarios/<territory>.json` (copied into the package by the build). The build is deterministic for the same raw files.

## Package files (`web/data/territories/<id>/`)

| File | Content |
|---|---|
| `manifest.json` | `schemaVersion:1`, `territoryId`, `datasetVersion` (`YYYY-MM-DD-<8 hex of checksums>`), label/region/country, `center`, `roadBounds`, `analysisBounds`, `projectionOrigin`, `files`, `checksums` (sha256 per file), `capabilities` (`available`/`partial`/`unavailable` per layer), `populationReferenceYear`, `populationLabel`, `populationCoverage`, `defaultScenarioId`, `coverage` |
| `roads.json` | Compact graph: `nodes=[osmId,lat,lon]`, `edges=[u,v,lengthM,speedMps,highwayIdx,nameIdx]` (indexes into `nodes`/`highways`/`names`), parallel `edgeWayIds` (OSM way per edge), `exits=[nodeIdx,side,name,wayId,highway]`. Stable directed segment id = `w<wayId>:<osmFrom>><osmTo>`; edge indexes are only valid inside one `datasetVersion`. |
| `assets.json` | `assets:[{id:"way/123"|"node/45",kind,roles?,name,lat,lon,building,sourceId,zone,access:[{i,metres,method,confidence}]}]`. Kinds: responder, hospital, clinic, pharmacy, school, fuel, supermarket (incl. convenience), station, hotel (incl. guest house, camp site), bridge, building. A POI node inside a building footprint is merged into that building (`roles`). |
| `population.json` | `[{id,population,referenceYear,geometryVintage,sourceId,polygons,junctions}]`; `polygons` GeoJSON order `[lon,lat]`, `junctions` = road node indexes inside the zone. Missing values would be `null` (none occur today). |
| `scenarios.json` | 3 presets + one `blank`. `type`: `historically-inspired` / `hypothetical` / `blank`. Hazards are `fire` or `zone` areas (circle or closed Bézier shape) or `roadname` closures (`name`, `at`, `r`). `sourceIds`, `assumptions`, `referenceDate`, optional `aliases` (old Paradise ids). |
| `sources.json` | Per source: publisher, title, url, downloadUrl, retrievedAt, referencePeriod, license, attribution, method, sha256 (OSM extract), `usage` (`data` = embedded, `reference` = link only), `redistributable`, status, limitations. |
| `quality.json` | Counts, components, exit audit, asset link quality, population coverage, notes. |

`web/data/catalog.json` lists the territories. The app reads catalog → manifest → files and validates manifest file names against `[a-z0-9_.-]+.json`. A shared link can select one catalog entry. Directed edge indexes require the same network revision. The manifests can list `compatibleRoadVersions` after a metadata-only change when the old and new `roads.json` checksums match. Do not copy that list into a regeneration with new roads.

## Importer rules (src/pipeline/build_roads.py, build_assets.py)

* Speeds: `maxspeed` bare numbers are km/h in Italy and mph in the USA; explicit `mph` / `km/h` always win; `IT:urban` etc. map to named limits; otherwise a per-country, per-class default (a modelling assumption, counted in `quality.json` as `speed:default`). Travel cost is free-flow time, not an ETA.
* Direction: `oneway=yes|1|true`, `-1`, roundabouts and motorways one-way (unless `oneway=no`); `reversible` treated as two-way (counted). No turn restrictions.
* Excluded: `access`/`motor_vehicle`/`vehicle` = no, private, agricultural, forestry, delivery (unless `motor_vehicle` explicitly allows), `service=parking_aisle|driveway|drive-through|emergency_access`. Counts per reason in `quality.json`.
* Components are kept and quantified (strongly connected components); nothing is dropped. Exits and asset links prefer the largest strongly connected component.
* Exits: crossings of `roadBounds` on motorway to tertiary roads with at least 300 m of continuation outside, in the main component, deduplicated within 80 m per road name. Local streets, short stubs and one-way roads that cannot be used both ways are rejected and counted. They are model boundaries, not shelters.
* Asset access: footprint node that is a road node, else entrance, else footprint centre, snapped to the nearest road node (main component) within 100 m; method, metres and a confidence class (`mapped`, `high` <= 30 m, `medium` <= 60 m, `low`) per link. Barriers, rivers, one-ways and gradients are not checked. Assets with no node within 100 m are listed as unlinked, never forced.
* Population: whole zones intersecting `analysisBounds` (Paradise, TIGER blocks) or belonging to the verified comune code (Italy: Villasimius PRO_COM 111105, Monterosso al Mare 11019, checked against ISTAT's official municipality list). Zones are never clipped or apportioned.

## Context data (`context.json`, `build_context.py`)

`build_territory.py` calls `build_context.py` which adds context sources: CDPH healthcare sites and the CAL FIRE FRAP Camp Fire perimeter (Paradise), Sardinia tourism 2025 and ISPRA IdroGEO municipal indicators (Italy). Downloads are cached in `data/raw/{california,tourism,ispra}`. The Italian packages contain municipal IdroGEO indicators for the ISPRA 2024 landslide and 2020 flood mosaics. All 23 values for each municipality matched the official municipal CSV export. Flood population and building exposure use 2011 census inputs on 2024 boundaries. Landslide population uses the 2021 census, and other indicators have their own input sources and years. ISPRA documents `-1` as unavailable. The [indicator download page](https://idrogeo.isprambiente.it/cms/open-data/) and [conditions of use](https://idrogeo.isprambiente.it/cms/wp-content/uploads/2025/07/Licenza_Condizioni_Uso_Pericolosita_Indicatori_Rischio_Frane_Alluvioni_ISPRA.pdf) identify CC BY 4.0 for the indicators. The underlying mosaics are separate products.

Every metric and layer cites a source id; `notAcquired` lists data that could not be obtained and why. Loaded in Relate as `ContextMetric`, `ContextLayer`, `DataGap` (views `context_metrics`, `data_gaps`).

## Hazard shapes

Area hazards (`fire`, `zone`) have two shapes: a circle (`at`, `r`) or a custom shape (`curve`): a closed cubic Bézier path like the Illustrator Pen tool.

```json
{"kind":"fire","at":[lat,lon],"curve":{"anchors":[{"p":[lat,lon],"h":[dx,dy]}, {"p":[lat,lon],"h":null}]}}
```

`p` is the anchor; `h` is a smooth handle in app metres (`x = lon*111320*cos(lat0)`, `y = -lat*110540`, lat0 = `projectionOrigin`); the in-handle mirrors the out-handle; `h: null` is a corner. 3 to 60 anchors. The path is flattened (cubic Bézier, ~10 m steps) and treated as a polygon: junctions inside are blocked and every directed segment touching it is closed. `src/pipeline/curve_geom.py` is the Python twin of `curveXY` in `web/app.js` (probe.py and build_context.py use it; the browser and probe agree on every preset). In Relate: `Hazard.shape` = `circle` | `curve` | `none`, `Hazard.geom` = the curve JSON.

`cfva_curve.py <shp> <COD_INCEND> <lat0> [max_error_ha]` fits the fewest anchors (smooth handles, local search) whose symmetric difference from the official CFVA perimeter is within the tolerance and prints the hazard JSON; Punta Molentis: 11 anchors, 5.0 ha error on 91.7 ha (2.7 ha missed, 2.3 ha extra), stored as `cfva.preset_curve_*` metrics. `cfva_cover.py` (circles, or an exact polygon) remains for comparison.

Villasimius: the official CFVA perimeter is read from `data/raw/sardinia/perim2025/` (from `areeIncendiatePerim2025.zip`) by `build_context.py`, which stores the simplified polygon and overlap metrics when the file is present.

The [CFVA 2025 layer metadata](https://webgis2.regione.sardegna.it/geonetwork/srv/api/records/R_SARDEG%3A18531c9d-820a-483a-b04f-77d619780b2d/formatters/xml) identifies CC BY 4.0 and links the ZIP used by the build. The packaged layer is the processed incident perimeter. The preset is derived from that perimeter. The layer has no chronology for the incident.

## Transport layer (`extract_transport.py`, `build_transport.py`)

Added after the road package. It does not rewrite roads, assets, population or scenarios.

```sh
# once per territory (minutes): stream the same Geofabrik .pbf, keep rail lines in service, stations/halts, ferry terminals, harbours, piers,
# marinas, aerodromes, heliports/helipads, runways, terminals and bus stations inside roadBounds
.venv/bin/python src/pipeline/extract_transport.py monterosso data/raw/osm/nord-ovest-latest.osm.pbf data/work/monterosso.transport.extract.json
# then (seconds): build web/data/territories/monterosso/transport.json, update manifest, checksum, quality and datasetVersion
cd src/pipeline && ../../.venv/bin/python build_transport.py monterosso
```

Only mapped OpenStreetMap infrastructure is used (ODbL); nothing about service, timetables, capacity or operator status is inferred. Yard, siding and spur rail is flagged auxiliary and never counts for line continuity; stations are snapped to through-line nodes of each track component; each site is linked to the road graph with the same strongly connected component and distance rule used for assets. The old `datasetVersion` is added to `compatibleRoadVersions` so shared links keep working. Scenario edits that do not touch roads (for example a changed default start position) also change `scenarios.json`, its checksum and the `datasetVersion` in the same way. After any change that alters the graph, rebuild the persistent databases (`scripts/build_territory_dbs.py --output <empty dir>`, then `--verify-only`; see `docs/JUDGES_DATABASES.md`). Full description: [Multimodal transport](MULTIMODAL_TRANSPORT.md).

## Dependency and restoration analysis

Relate holds typed roads, access links, census membership, closure provenance and sources. The WASM integration tests verify imported endpoints, lengths and travel costs against every JavaScript adjacency row. JavaScript computes directed reachability and a weighted example route using the existing traversal and Dijkstra. The Graph view reads native Relate relationship queries by stable ID. Details show the exact query text, scope, rows and duration.

`compareRestorations` evaluates up to 20 active closure actions individually against the same snapshot. Existing overlap and node exclusions remain in effect. For each alternative, JavaScript determines the complete eligible sets with the all-access rule. Relate joins those IDs to mapped roads and counts distinct assets and zones in batches. The 200-ID limit is for display samples, with explicit totals and truncation markers. A restored zone has no remaining newly isolated road node. Its resident count is contextual. Buildings and services can overlap. Sites reachable by responders and sites that can reach healthcare, food or fuel are directional and separate measures. Category counts cover mapped targets, and a category with no linked target is unavailable.

Preview uses the existing map and a hypothetical overlay. It keeps active hazards, routes, selection and share state intact. Area removals are explicit hypothetical removal of the entire hazard. The assistant uses the same bounded queries and comparisons as the views.
