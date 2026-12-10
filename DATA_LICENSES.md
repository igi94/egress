# Data and third-party software notices

## Data

The shipped packages are processed datasets; their source-specific licence, attribution, retrieval period, limitations and use are recorded in each `web/data/territories/<id>/sources.json`. This inventory is derived from those records. An embedded record is marked redistributable in all current packages; reference-only records are not bundled as source documents. Retain the source records and this notice with derived graph snapshots.

- OpenStreetMap: © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), [attribution and copyright](https://www.openstreetmap.org/copyright). OSM-derived road/asset data and preview data remain available under ODbL; raw PBFs are not included. Other layers retain their own terms.
- Transport infrastructure (rail lines and stations, ferry terminals, harbours, marinas, aerodromes, heliports, helipads, bus stations, ferry-route ways, piers, runways): extracted from the same OpenStreetMap extracts, ODbL 1.0, © OpenStreetMap contributors; stored as `transport.json` in each territory package. Only objects mapped in OSM are present; no timetable, capacity, operator-status or service data exists in the package or is inferred. Relation-only ferry routes are not read.
- Basemap: [OpenFreeMap](https://openfreemap.org) vector tiles with its native "Dark" style, schema © [OpenMapTiles](https://openmaptiles.org), data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Fetched at run time, not redistributed as data, no API key. The images in `media/` are screen captures that include rendered basemap tiles, with the attribution visible in each capture. The style also references Natural Earth shaded relief (public domain) served by OpenFreeMap. The map UI shows "OpenFreeMap © OpenMapTiles Data from OpenStreetMap" with links. The public instance states no request limits and allows commercial use, offers no availability guarantee, may be discontinued without notice, and its [terms](https://openfreemap.org/tos/) forbid automated data collection (read on 2026-12-07).
- Map renderer: MapLibre GL JS 6.21.0, BSD-3-Clause, vendored in `web/vendor/maplibre/` with its licence.
- Previews: generated from shipped road geometry and modeled scenario shapes; `web/previews/sources.json` records versions and attribution.
- Data licences do not establish completeness, operational accuracy or legal permission for emergency deployment.

## Per-territory inventory

- **paradise — OpenStreetMap regional extract**: ODbL 1.0. Processed data. Attribution: © OpenStreetMap contributors. [Source](https://download.geofabrik.de/) · [Licence](https://www.openstreetmap.org/copyright).
- **paradise — TIGERweb Census 2020 Blocks (POP100)**: US Government work, public domain. Processed data. Attribution: US Census Bureau, 2020 Census. [Source](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/tigerWMS_Census2020/MapServer/10) · [Licence](https://www.census.gov/about/policies/open-gov/open-data.html).
- **paradise — NIST TN 2135 Appendix F: Fire Spread Data (timed, georeferenced fire observations)**: NIST data: US Government work, not subject to copyright in the United States. Processed data. Attribution: NIST, Technical Note 2135 (2021), Appendix F. [Source](https://catalog.data.gov/dataset/data-supporting-the-case-study-of-the-2018-camp-fire) · [Licence](https://www.nist.gov/open/license).
- **paradise — Fire perimeters**: Not embedded: linked as a reference only. Reference only. Attribution: CAL FIRE FRAP. [Source](https://www.fire.ca.gov/what-we-do/fire-resource-assessment-program/fire-perimeters) · [Licence](https://www.fire.ca.gov/what-we-do/fire-resource-assessment-program/fire-perimeters).
- **paradise — Licensed and Certified Healthcare Facility Locations**: CC BY (as listed in the data.ca.gov catalogue record). Processed data. Attribution: California Department of Public Health. [Source](https://data.chhs.ca.gov/dataset/licensed-and-certified-healthcare-facility-listing) · [Licence](http://www.opendefinition.org/licenses/cc-by).
- **paradise — California Historical Fire Perimeters (Camp Fire 2018 final perimeter)**: CC BY (as listed in the data.gov / data.ca.gov catalogue record). Processed data. Attribution: CAL FIRE FRAP. [Source](https://catalog.data.gov/dataset/california-historical-fire-perimeters) · [Licence](http://www.opendefinition.org/licenses/cc-by).
- **villasimius — OpenStreetMap regional extract**: ODbL 1.0. Processed data. Attribution: © OpenStreetMap contributors. [Source](https://download.geofabrik.de/) · [Licence](https://www.openstreetmap.org/copyright).
- **villasimius — Basi territoriali 2021: sezioni di censimento con popolazione residente (POP21)**: CC BY 3.0 IT. Processed data. Attribution: Fonte: elaborazione su dati ISTAT, basi territoriali 2021. [Source](https://www.istat.it/notizia/basi-territoriali-e-variabili-censuarie/) · [Licence](https://www.istat.it/en/legal-notices-and-privacy).
- **villasimius — Villasimius, dopo l'incendio il Comune chiude la spiaggia di Punta Molentis**: Not embedded: linked as a reference only. Reference only. Attribution: Rai News / TGR Sardegna. [Source](https://www.rainews.it/tgr/sardegna/articoli/2025/07/villasimius-dopo-lincendio-il-comune-chiude-la-spiaggia-di-punta-molentis-8b592245-2e8b-4a4d-b5b9-c3871459e078.html) · [Licence](https://www.rainews.it/tgr/sardegna/articoli/2025/07/villasimius-dopo-lincendio-il-comune-chiude-la-spiaggia-di-punta-molentis-8b592245-2e8b-4a4d-b5b9-c3871459e078.html).
- **villasimius — Movimenti turistici 2025 - dati comunali per mese e macro-tipologia**: CC BY 4.0. Processed data. Attribution: Regione Autonoma della Sardegna, Osservatorio del Turismo. [Source](https://osservatorio.sardegnaturismo.it/it/content/movimenti-turistici-2025-dati-comunali-mese-e-macro-tipologia) · [Licence](https://creativecommons.org/licenses/by/4.0/).
- **villasimius — IdroGEO municipal indicators (landslide and flood exposure)**: CC BY 4.0. Processed data. Attribution: ISPRA (2024) Pericolosità e indicatori di rischio frane e ISPRA (2020) Pericolosità e indicatori di rischio alluvioni – Piattaforma IdroGEO. [Source](https://idrogeo.isprambiente.it/) · [Licence](https://creativecommons.org/licenses/by/4.0/deed.it) · [Licence evidence](https://idrogeo.isprambiente.it/cms/wp-content/uploads/2025/07/Licenza_Condizioni_Uso_Pericolosita_Indicatori_Rischio_Frane_Alluvioni_ISPRA.pdf).
- **villasimius — Perimetri delle aree percorse dal fuoco 2025 (PERIMETRI-2025)**: CC BY 4.0. Processed data. Attribution: Regione Autonoma della Sardegna - CFVA. [Source](https://www.sardegnageoportale.it/index.php?c=14401&na=1&nolb=1&s=470063&tb=14401&v=2&xsl=2425) · [Licence](https://creativecommons.org/licenses/by/4.0/) · [Licence evidence](https://webgis2.regione.sardegna.it/geonetwork/srv/api/records/R_SARDEG%3A18531c9d-820a-483a-b04f-77d619780b2d/formatters/xml).
- **monterosso — OpenStreetMap regional extract**: ODbL 1.0. Processed data. Attribution: © OpenStreetMap contributors. [Source](https://download.geofabrik.de/) · [Licence](https://www.openstreetmap.org/copyright).
- **monterosso — Basi territoriali 2021: sezioni di censimento con popolazione residente (POP21)**: CC BY 3.0 IT. Processed data. Attribution: Fonte: elaborazione su dati ISTAT, basi territoriali 2021. [Source](https://www.istat.it/notizia/basi-territoriali-e-variabili-censuarie/) · [Licence](https://www.istat.it/en/legal-notices-and-privacy).
- **monterosso — Alluvione 2011, misure di salvaguardia (cartografia 247080)**: Not embedded: linked as a reference only. Reference only. Attribution: Regione Liguria. [Source](https://www.regione.liguria.it/homepage-ambiente/cosa-cerchi/territorio/assetto-idrogeologico-del-territorio/alluvione-anno-2011-misure-di-salvaguardia.html) · [Licence](https://www.regione.liguria.it/homepage-ambiente/cosa-cerchi/territorio/assetto-idrogeologico-del-territorio/alluvione-anno-2011-misure-di-salvaguardia.html).
- **monterosso — IdroGEO: landslide and flood hazard platform (IFFI)**: Not embedded: linked as a reference only. Reference only. Attribution: ISPRA. [Source](https://idrogeo.isprambiente.it/) · [Licence](https://idrogeo.isprambiente.it/).
- **monterosso — IdroGEO municipal indicators (landslide and flood exposure)**: CC BY 4.0. Processed data. Attribution: ISPRA (2024) Pericolosità e indicatori di rischio frane e ISPRA (2020) Pericolosità e indicatori di rischio alluvioni – Piattaforma IdroGEO. [Source](https://idrogeo.isprambiente.it/) · [Licence](https://creativecommons.org/licenses/by/4.0/deed.it) · [Licence evidence](https://idrogeo.isprambiente.it/cms/wp-content/uploads/2025/07/Licenza_Condizioni_Uso_Pericolosita_Indicatori_Rischio_Frane_Alluvioni_ISPRA.pdf).

ISTAT note: the source records above were written with the licence shown at retrieval (CC BY 3.0 IT). ISTAT's [legal notes](https://www.istat.it/note-legali/), read on 2026-12-09, now state Creative Commons Attribution 4.0. The required attribution ("Fonte: elaborazione su dati ISTAT") is the same under both.

## Software

- Relate by Neo4j: [upstream repository](https://github.com/relatedb/relate), Apache-2.0. Upstream license text and notices from release source commit `4e96186113793d9e770e884035b31a998eca8a27` (1.5.0) are included under `web/vendor/relate/`. The original vendored WASM was introduced by Egress commit `5002254a07e88c4c0eb36f74b3c1f317e9588588`; the exact vendored `relate_bg.wasm` and `relate.js` were verified byte-for-byte against the official v1.5.0 release archive in GitHub Actions run 47679682461. The licence/notice files were retrieved from the release source, rather than claiming the archive contained matching files. Retain the notices for public distribution. Native store tooling is pinned separately to relate-db 1.5.0.
- Graph renderer: Sigma 3.0.2, Graphology 0.26.0, Graphology Layout ForceAtlas2 0.10.1; bundled notices in [web/vendor/graph/LICENSES.txt](web/vendor/graph/LICENSES.txt) and rebuild instructions in [web/vendor/graph/README.md](web/vendor/graph/README.md).
- Python pipeline: dependencies are installed separately, not vendored in this repo.
- Egress application code: Apache License 2.0, see [LICENSE](LICENSE). This licence covers the Egress source code only; it does not relicense the data or the third-party software listed in this file, which keep their own terms.

## Summary by licence

| Material | Licence |
|---|---|
| Egress source code | Apache-2.0 |
| OpenStreetMap-derived roads, sites, transport, previews and database content | ODbL 1.0 |
| ISTAT census sections (Villasimius, Monterosso) | CC BY 3.0 IT as recorded at retrieval; ISTAT's current legal notes state CC BY 4.0 for site content and data. Attribution is given either way |
| IdroGEO indicators (ISPRA), CFVA fire perimeters, Sardinia tourism statistics | CC BY 4.0 |
| US Census Bureau, NIST data | US Government work |
| CAL FIRE FRAP perimeters, CDPH facility listing | CC BY (as listed in the catalogue records) |
| Relate by Neo4j (vendored WASM and loader) | Apache-2.0 |
| MapLibre GL JS | BSD-3-Clause |
| Sigma, Graphology, ForceAtlas2 | bundled notices in `web/vendor/graph/LICENSES.txt` |

The `databases/*.rl` files are derived from these datasets: the same terms apply to their content, including ODbL for the OpenStreetMap-derived part.

Licence metadata above is as declared by each source record. It is not an independent legal opinion.
