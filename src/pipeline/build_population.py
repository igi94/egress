"""Build population.json: statistical zones with population, polygons and linked road nodes."""
import json
from pathlib import Path

import requests
import shapefile
from pyproj import Transformer
from shapely.geometry import Point, mapping, shape
from shapely.strtree import STRtree

from geo import inside

TIGER = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/tigerWMS_Census2020/MapServer/10/query"


def fetch_tiger(bounds, cache: Path):
    if cache.exists():
        return json.loads(cache.read_text())
    s, w, n, e = bounds
    feats, offset = [], 0
    while True:
        r = requests.get(TIGER, params={
            "where": "1=1", "geometry": f"{w},{s},{e},{n}", "geometryType": "esriGeometryEnvelope", "inSR": 4326,
            "spatialRel": "esriSpatialRelIntersects", "outFields": "GEOID,POP100", "outSR": 4326, "f": "geojson",
            "resultOffset": offset, "resultRecordCount": 1000, "returnGeometry": "true"}, timeout=120,
            headers={"User-Agent": "egress-data-pipeline/0.1"})
        r.raise_for_status()
        page = r.json().get("features", [])
        feats += page
        if len(page) < 1000:
            break
        offset += len(page)
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
    return {"type": "FeatureCollection", "features": feats}


def load_istat(shp_path, pro_com):
    tr = Transformer.from_crs(32632, 4326, always_xy=True)
    rd = shapefile.Reader(str(shp_path), encoding="latin1")
    names = [f[0] for f in rd.fields[1:]]
    feats = []
    for sr in rd.iterShapeRecords():
        rec = dict(zip(names, sr.record))
        if rec["PRO_COM"] != pro_com:
            continue
        geo = sr.shape.__geo_interface__
        def conv(c):
            return [list(tr.transform(x, y)) for x, y in c]
        if geo["type"] == "Polygon":
            coords = [conv(r) for r in geo["coordinates"]]
        else:
            coords = [[conv(r) for r in p] for p in geo["coordinates"]]
        feats.append({"type": "Feature", "properties": {"GEOID": str(rec["SEZ21_ID"]), "POP100": int(rec["POP21"]), "PRO_COM": rec["PRO_COM"]},
                      "geometry": {"type": geo["type"], "coordinates": coords}})
    return {"type": "FeatureCollection", "features": feats}


def build(fc, graph, bounds, source_id, ref_year, vintage, simplify=2e-5):
    pts = [Point(lo, la) for _, la, lo in graph["nodes"]]
    tree = STRtree(pts)
    zones, outside = [], 0
    for f in sorted(fc["features"], key=lambda f: f["properties"]["GEOID"]):
        geom = shape(f["geometry"])
        minx, miny, maxx, maxy = geom.bounds
        if not (maxy >= bounds[0] and miny <= bounds[2] and maxx >= bounds[1] and minx <= bounds[3]):
            outside += 1
            continue
        hits = sorted(int(i) for i in tree.query(geom, predicate="contains"))
        simple = geom.simplify(simplify, preserve_topology=True)
        polys = mapping(simple)
        polys = [polys["coordinates"]] if polys["type"] == "Polygon" else polys["coordinates"]
        pop = f["properties"]["POP100"]
        zones.append({"id": f["properties"]["GEOID"], "population": None if pop is None else int(pop),
                      "referenceYear": ref_year, "geometryVintage": vintage, "sourceId": source_id,
                      "polygons": [[[[round(x, 5), round(y, 5)] for x, y in ring] for ring in poly] for poly in polys],
                      "junctions": hits})
    return zones, {"zones": len(zones), "zonesWithRoadNodes": sum(1 for z in zones if z["junctions"]),
                   "population": sum(z["population"] or 0 for z in zones),
                   "populationInZonesWithRoadNodes": sum(z["population"] or 0 for z in zones if z["junctions"]),
                   "zonesWithoutRoadNodes": sum(1 for z in zones if not z["junctions"])}
