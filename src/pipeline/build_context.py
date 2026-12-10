"""Context and supplementary data for one territory (P1 sources).

Produces context.json: aggregated metrics, reference polygons and an explicit list of data NOT acquired,
each with its source id. Also yields supplementary asset records (CDPH healthcare) for Paradise.
Raw downloads are cached under data/raw (git-ignored). Nothing is invented: a failed download is recorded
as not acquired with the reason.
"""
import csv
import json
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

from shapely.geometry import MultiPolygon, Point, Polygon, shape
from shapely.strtree import STRtree

from geo import hav

HERE = Path(__file__).parent
ROOT = HERE.parent.parent
RAW = ROOT / "data" / "raw"

CDPH_URL = ("https://data.chhs.ca.gov/dataset/3b5b80e8-6b8d-4715-b3c0-2699af6e72e5/resource/"
            "f0ae5731-fef8-417f-839d-54a0ed3a126e/download/health_facility_locations.csv")
FRAP_URL = ("https://services1.arcgis.com/jUJYIo9tSA7EHvfZ/arcgis/rest/services/California_Historic_Fire_Perimeters/"
            "FeatureServer/0/query")
TOURISM_URL = ("https://s3.eu-west-1.amazonaws.com/opendata.sardegnaturismocloud.it/IT/turismo/domanda/ricettivita/"
               "movimenti-turistici/2025/csv_opendata_comuni_2025.csv")
IDROGEO_URL = "https://idrogeo.isprambiente.it/api/pir/comuni/{code}"

# CDPH facility types that are service sites (not residential care homes, whose addresses we do not publish).
CDPH_KIND = {"GACH": "hospital", "RHC/MD": "clinic", "RHC/OP": "clinic", "COMTYC": "clinic", "CHC": "clinic",
             "PHC": "clinic", "FQHC": "clinic", "CLINIC": "clinic"}

# ISPRA IdroGEO municipal indicators (field -> label, unit). P=flood probability class, landslide classes P1..P4/AA.
IDROGEO_FIELDS = [
    ("pop_res021", "Resident population (Census 2021)", "people"),
    ("pop_idr_p3", "Population in flood area, high probability (P3)", "people"),
    ("pop_idr_p2", "Population in flood area, medium probability (P2)", "people"),
    ("pop_idr_p1", "Population in flood area, low probability (P1)", "people"),
    ("pop_fr_p4", "Population in landslide area, very high hazard (P4)", "people"),
    ("pop_fr_p3", "Population in landslide area, high hazard (P3)", "people"),
    ("pop_fr_p2", "Population in landslide area, medium hazard (P2)", "people"),
    ("pop_fr_p1", "Population in landslide area, moderate hazard (P1)", "people"),
    ("pop_fr_aa", "Population in landslide attention areas (AA)", "people"),
    ("ed_tot", "Buildings (IGMI national database)", "buildings"),
    ("ed_idr_p3", "Buildings in flood area, high probability (P3)", "buildings"),
    ("ed_idr_p2", "Buildings in flood area, medium probability (P2)", "buildings"),
    ("ed_idr_p1", "Buildings in flood area, low probability (P1)", "buildings"),
    ("ed_fr_p4", "Buildings in landslide area, very high hazard (P4)", "buildings"),
    ("ed_fr_p3", "Buildings in landslide area, high hazard (P3)", "buildings"),
    ("ed_fr_p2", "Buildings in landslide area, medium hazard (P2)", "buildings"),
    ("ed_fr_p1", "Buildings in landslide area, moderate hazard (P1)", "buildings"),
    ("im_tot", "Businesses (local units)", "units"),
    ("im_idr_p3", "Businesses in flood area, high probability (P3)", "units"),
    ("im_fr_p4", "Businesses in landslide area, very high hazard (P4)", "units"),
    ("bbcc_id_p3", "Cultural heritage sites in flood area, high probability (P3)", "sites"),
    ("bbcc_fr_p4", "Cultural heritage sites in landslide area, very high hazard (P4)", "sites"),
    ("ar_kmq", "Municipal area", "km2"),
]


def fetch(url, dest, params=None, timeout=120):
    dest = Path(dest)
    if dest.exists() and dest.stat().st_size:
        return dest
    full = url + ("?" + urllib.parse.urlencode(params) if params else "")
    req = urllib.request.Request(full, headers={"User-Agent": "egress-pipeline/1.0"})
    dest.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(req, timeout=timeout) as r, open(dest, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    return dest


def metric(mid, label, value, unit, period, scope, source, derivation, caveat=None):
    m = {"id": mid, "label": label, "value": value, "unit": unit, "period": period, "scope": scope,
         "sourceId": source, "derivation": derivation}
    if caveat:
        m["caveat"] = caveat
    return m


# ---------------------------------------------------------------- Paradise
def cdph_assets(cfg, osm_assets):
    """CDPH licensed/certified healthcare service sites inside the analysis bounds that OSM does not already map."""
    path = fetch(CDPH_URL, RAW / "california" / "health_facility_locations.csv")
    ab = cfg["analysisBounds"]
    found, added, skipped = 0, [], []
    health = [a for a in osm_assets if a["kind"] in ("hospital", "clinic")]
    for row in csv.DictReader(open(path, encoding="utf-8-sig", errors="replace")):
        try:
            la, lo = float(row["LATITUDE"]), float(row["LONGITUDE"])
        except ValueError:
            continue
        if not (ab[0] <= la <= ab[2] and ab[1] <= lo <= ab[3]) or row["FAC_STATUS_TYPE_CODE"] != "OPEN":
            continue
        kind = CDPH_KIND.get(row["FAC_TYPE_CODE"].strip())
        if not kind:
            skipped.append(row["FAC_TYPE_CODE"].strip())
            continue
        found += 1
        if any(hav((la, lo), (a["lat"], a["lon"])) <= 150 for a in health):
            continue  # already mapped by OSM within 150 m
        added.append({"id": "cdph/" + row["FACID"], "kind": kind, "roles": None, "name": row["FACNAME"].title(),
                      "lat": round(la, 6), "lon": round(lo, 6), "building": False, "sourceId": "cdph-facilities",
                      "tags": {"facilityType": row["FAC_TYPE_CODE"].strip(), "dataDate": row["DATA_DATE"]}})
    return added, {"cdphServiceSitesInBounds": found, "cdphAddedNotInOsm": len(added),
                   "cdphResidentialOrOtherTypesNotPublished": len(skipped)}


def frap_camp(cfg, assets, zones, scenario_hazards):
    """CAL FIRE FRAP final Camp Fire perimeter as a reference polygon + overlap statistics."""
    path = fetch(FRAP_URL, RAW / "california" / "frap_camp_2018.geojson",
                 {"where": "FIRE_NAME='CAMP' AND YEAR_=2018 AND GIS_ACRES>1000", "outFields": "*", "f": "geojson"})
    fc = json.loads(Path(path).read_text())
    feat = fc["features"][0]
    p = feat["properties"]
    geom = shape(feat["geometry"]).simplify(0.0003)  # ~30 m
    polys = list(geom.geoms) if isinstance(geom, MultiPolygon) else [geom]
    ab = cfg["analysisBounds"]
    layer = {
        "id": "frap-camp-2018-final", "label": "Camp Fire final perimeter (CAL FIRE FRAP)", "kind": "reference-polygon",
        "sourceId": "calfire-frap-data",
        "note": "Final mapped perimeter, simplified to ~30 m. It is NOT the area burning at any given hour and has no timing.",
        "attributes": {"incident": p["INC_NUM"], "alarmDate": "2018-11-08", "gisAcres": p["GIS_ACRES"]},
        "polygons": [[[round(y, 5), round(x, 5)] for x, y in poly.exterior.coords] for poly in polys],
    }
    tree = STRtree(polys)

    def inside_(lat, lon):
        pt = Point(lon, lat)
        return any(polys[int(j)].covers(pt) for j in tree.query(pt))

    in_assets = [a for a in assets if inside_(a["lat"], a["lon"])]
    ms = [metric("frap.assets_inside_final_perimeter", "Mapped assets inside the final Camp Fire perimeter",
                 len(in_assets), "assets", "2018-11-08..2018-11-25", "analysis area", "calfire-frap-data",
                 "point in polygon, assets.json vs FRAP final perimeter",
                 "OSM snapshot is post-fire; many buildings present in 2018 were destroyed and are not in OSM."),
          metric("frap.assets_total", "Mapped assets in the analysis area", len(assets), "assets", "OSM snapshot",
                 "analysis area", "osm", "count of assets.json")]
    circles = [h for h in scenario_hazards if h.get("kind") == "fire"]
    if circles:
        n_in = sum(1 for h in circles if inside_(h["at"][0], h["at"][1]))
        ms.append(metric("frap.nist_circles_inside_final_perimeter", "NIST-derived fire circles whose centre lies in the final perimeter",
                         n_in, f"of {len(circles)} circles", "2018-11-08 07:45-08:30", "preset camp-fire", "calfire-frap-data",
                         "circle centre point in polygon", "Consistency check only; circles are observations, perimeter is final."))
    return layer, ms


# ---------------------------------------------------------------- Italy
def tourism(cfg):
    path = fetch(TOURISM_URL, RAW / "tourism" / "csv_opendata_comuni_2025.csv", timeout=300)
    name = cfg["tourism"]["comune"]
    arr, pres = defaultdict(int), defaultdict(int)
    rows = 0
    for r in csv.DictReader(open(path, encoding="utf-8")):
        if r["comune"] == name:
            rows += 1
            arr[int(r["mese"])] += int(r["arrivi"])
            pres[int(r["mese"])] += int(r["presenze"])
    if not rows:
        return []
    days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    out = []
    for m in range(1, 13):
        mm = f"{m:02d}"
        out.append(metric(f"tourism.arrivals.2025-{mm}", f"Tourist arrivals, {name}, 2025-{mm}", arr[m], "arrivals",
                          f"2025-{mm}", name, "sardegna-turismo-2025", "sum over macro-type x origin rows of the CSV for the municipality",
                          "Registered accommodation only (Sired-Ross1000); unregistered stays are absent."))
        out.append(metric(f"tourism.nights.2025-{mm}", f"Tourist nights (presenze), {name}, 2025-{mm}", pres[m], "nights",
                          f"2025-{mm}", name, "sardegna-turismo-2025", "sum over macro-type x origin rows of the CSV for the municipality"))
        out.append(metric(f"tourism.avg_guests_per_night.2025-{mm}", f"Average registered guests per night, {name}, 2025-{mm}",
                          round(pres[m] / days[m - 1]), "guests", f"2025-{mm}", name, "sardegna-turismo-2025",
                          "nights / days in month (derived)",
                          "Monthly average of registered overnight stays, not people present at a location or hour."))
    return out


def idrogeo_period(field):
    if "_fr_" in field:
        return "ISPRA landslide mosaic 2024"
    if "_idr_" in field or field.startswith("bbcc_id_"):
        return "ISPRA flood mosaic 2020 (2024 boundaries)"
    return {
        "pop_res021": "ISTAT Census 2021",
        "ed_tot": "IGMI national database 2025",
        "im_tot": "ISTAT ASIA 2022",
        "ar_kmq": "ISTAT boundaries 2024",
    }[field]


def idrogeo(cfg):
    code = cfg["population"]["proCom"]
    path = fetch(IDROGEO_URL.format(code=code), RAW / "ispra" / f"idrogeo_comune_{code}.json")
    d = json.loads(Path(path).read_text())
    out = []
    for field, label, unit in IDROGEO_FIELDS:
        if field in d and d[field] not in (None, -1):
            out.append(metric(f"idrogeo.{field}", f"{label} - {d['nome']}", d[field], unit, idrogeo_period(field),
                              d["nome"], "ispra-idrogeo-data", f"IdroGEO API field {field}, municipality {code}",
                              "Municipal aggregate; hazard classes can be nested and must not be added together. Not a footprint of any past event."))
    return out


def cfva_perimeter(cfg, assets, zones, scenarios):
    """Official CFVA burned-area perimeter (Sardinia) as reference polygon + overlap statistics. Optional local file."""
    import shapefile
    from pyproj import Transformer
    from shapely.ops import transform as shp_transform

    c = cfg["cfva"]
    shp = RAW / c["shapefile"]
    if not shp.exists():
        return None, []
    rec = next((sr for sr in shapefile.Reader(str(shp)).shapeRecords() if sr.record["COD_INCEND"] == c["code"]), None)
    if rec is None:
        return None, []
    r = rec.record
    to_wgs = Transformer.from_crs(7791, 4326, always_xy=True)
    to_utm = Transformer.from_crs(4326, 7791, always_xy=True)
    g_utm = shape(rec.shape.__geo_interface__)
    g = shp_transform(to_wgs.transform, g_utm).simplify(0.0001)  # ~10 m
    polys = list(g.geoms) if isinstance(g, MultiPolygon) else [g]
    tree = STRtree(polys)

    def inside_(lat, lon):
        pt = Point(lon, lat)
        return any(polys[int(j)].covers(pt) for j in tree.query(pt))

    day, mon, yr = r["DATA"].split("/")
    layer = {"id": "cfva-2025-" + c["code"].replace("/", "-").lower(), "label": f"CFVA burned-area perimeter {c['code']} ({r['TOPONIMO'].title()}, {r['COMUNE'].title()})",
             "kind": "reference-polygon", "sourceId": "cfva-perimetri-2025",
             "note": "Final burned perimeter, simplified to ~10 m; no timing. Matched to Punta Molentis by date, municipality and position (record toponym: RIU TROTTU).",
             "attributes": {"incident": c["code"], "date": f"{yr}-{mon}-{day}", "totalHa": r["TOTALE_HA"], "woodlandHa": r["BOSCO_HA"], "otherHa": r["NOBOSCO_HA"], "type": r["TIPOLOGIA"]},
             "polygons": [[[round(y, 5), round(x, 5)] for x, y in poly.exterior.coords] for poly in polys]}
    inside_assets = [a for a in assets if inside_(a["lat"], a["lon"])]
    zpoly = [(z, Polygon(pl[0], pl[1:]).buffer(0)) for z in zones for pl in z["polygons"]]
    hit = {z["id"]: z for z, zp in zpoly if zp.intersects(g)}
    src = "cfva-perimetri-2025"
    ms = [metric("cfva.perimeter_area_ha", "Official burned area, incident " + c["code"], r["TOTALE_HA"], "ha", f"{yr}-{mon}-{day}", r["COMUNE"].title(), src, "TOTALE_HA attribute of the CFVA layer"),
          metric("cfva.assets_inside_perimeter", "Mapped assets inside the official perimeter", len(inside_assets), "assets", f"{yr}-{mon}-{day}", "analysis area", src, "point in polygon, assets.json vs CFVA perimeter", "Current OSM snapshot, not 2025 contents."),
          metric("cfva.zones_intersecting_perimeter", "Population zones intersecting the official perimeter", len(hit), "zones", f"{yr}-{mon}-{day}", "analysis area", src, "polygon intersection"),
          metric("cfva.residents_in_zones_intersecting_perimeter", "Residents of whole zones that intersect the perimeter", sum(z["population"] for z in hit.values()), "residents", "Census 2021", "whole zones", src,
                 "sum of zone populations (zones are never clipped)", "Not the people in the burned area; whole-zone totals overstate exposure.")]
    curve = next((h.get("curve") for sc in scenarios if sc["id"] == "punta-molentis" for h in sc["hazards"] if h.get("curve")), None)
    if curve:
        from curve_geom import curve_polygon
        # compare in the app's metric projection (the one the preset is evaluated in)
        import math
        c0 = math.cos(math.radians(cfg["center"][0]))
        off = Polygon([(lo * 111320 * c0, -la * 110540) for lo, la in g.exterior.coords]).buffer(0) if g.geom_type == "Polygon" else None
        pre = curve_polygon(curve, cfg["center"][0])
        ms.append(metric("cfva.preset_curve_anchors", "Control points of the preset curve", len(curve["anchors"]), "points", "preset punta-molentis", "preset", src, "count of anchors"))
        ms.append(metric("cfva.preset_curve_area_ha", "Area of the preset curve", round(pre.area / 1e4, 2), "ha", "preset punta-molentis", "preset", src, "flattened Bézier area in app metres"))
        if off is not None:
            ms.append(metric("cfva.preset_curve_symmetric_difference_ha", "Preset curve vs official perimeter: area that differs", round(pre.symmetric_difference(off).area / 1e4, 2), "ha", "preset punta-molentis", "preset", src,
                             "symmetric difference in app metres (official polygon simplified at ~10 m)", "Coverage error of the 11-point approximation, both over- and under-coverage."))
            ms.append(metric("cfva.preset_curve_missed_ha", "Official burned area not covered by the preset curve", round(off.difference(pre).area / 1e4, 2), "ha", "preset punta-molentis", "preset", src, "official minus curve"))
            ms.append(metric("cfva.preset_curve_extra_ha", "Preset curve area outside the official perimeter", round(pre.difference(off).area / 1e4, 2), "ha", "preset punta-molentis", "preset", src, "curve minus official"))
    return layer, ms


def build(tid, cfg, assets, zones, scenarios):
    """Returns (context dict, extra assets, extra source ids, capability overrides, stats)."""
    ctx = {"schemaVersion": 1, "territoryId": tid, "metrics": [], "layers": [], "notAcquired": []}
    extra_assets, extra_sources, caps, stats = [], [], {}, {}
    if tid == "paradise":
        extra_assets, st = cdph_assets(cfg, assets)
        stats.update(st)
        extra_sources.append("cdph-facilities")
        hazards = [h for s in scenarios if s["id"] == "camp-fire" for h in s.get("hazards", [])]
        layer, ms = frap_camp(cfg, assets + extra_assets, zones, hazards)
        ctx["layers"].append(layer)
        ctx["metrics"] += ms
        extra_sources.append("calfire-frap-data")
        ctx["notAcquired"] += [
            {"item": "Evacuation zones (Butte County / Paradise)", "capability": "evacuationZones",
             "reason": "No public static zone service found: the statewide Cal OES aggregation layer returned no Butte County zones and the Butte County GIS portal exposes no evacuation-zone service. Zones are also an operational, changing definition.",
             "checked": ["https://services.arcgis.com/BLN4oKB0N1YSgvY8/ArcGIS/rest/services/CA_EVACUATIONS_CalOESHosted_view/FeatureServer/0", "https://gisportal.buttecounty.net/arcgis/rest/services"]},
            {"item": "Fire progression beyond NIST observations 07:45-08:30", "capability": "historicalHazards",
             "reason": "Only the NIST TN 2135 observations in that window are used; no interpolated flame front is invented."},
            {"item": "2018 healthcare (Feather River Hospital)", "capability": "assets",
             "reason": "The CDPH listing is the current (2026) state; facilities closed by the fire are not in it and are not reconstructed."},
            {"item": "Microsoft GlobalMLBuildingFootprints", "capability": "assets",
             "reason": "Evaluated, not adopted: footprints would add machine-detected buildings of unknown epoch to an OSM snapshot already post-fire; no way to separate pre- and post-fire buildings, so it would not improve a historically meaningful coverage."}]
    else:
        if cfg.get("tourism"):
            ms = tourism(cfg)
            ctx["metrics"] += ms
            if ms:
                extra_sources.append("sardegna-turismo-2025")
                caps["tourism"] = "partial"
        ctx["metrics"] += idrogeo(cfg)
        extra_sources.append("ispra-idrogeo-data")
        if cfg.get("cfva"):
            layer, ms = cfva_perimeter(cfg, assets, zones, scenarios)
            if layer:
                ctx["layers"].append(layer)
                ctx["metrics"] += ms
                extra_sources.append("cfva-perimetri-2025")
        ctx["notAcquired"] += [
            {"item": "Official evacuation / assembly areas from municipal civil protection plan", "capability": "evacuationZones",
             "reason": "Plan attachments and their licences were not identified as machine-readable open data; geometric exits are NOT substitutes for official areas."},
            {"item": "IFFI / PAI hazard polygons", "capability": "historicalHazards",
             "reason": "Only municipal aggregates from the IdroGEO API were acquired; polygon layers need per-dataset licence checks (ISPRA publishes some layers as CC BY-SA 4.0)."}]
        if tid == "villasimius":
            ctx["notAcquired"] += [
                {"item": "Sardegna DBGT 10k buildings/roads", "capability": "assets",
                 "reason": "Deferred by the project owner (2026-12-06): the download host was unreachable from the build machine and the files were not supplied. DBGT would only be a cross-check of buildings, roads and bridges (it has no services). OSM remains the only building/road source, so its completeness is not cross-checked.",
                 "checked": ["https://webgis.regione.sardegna.it/scaricocartografiaETL/DBGT10K_2022/"]},
                {"item": "Accommodation facility list (individual structures)", "capability": "tourism",
                 "reason": "P2; only municipal monthly aggregates are used. Individual private lodgings are intentionally not placed on the graph."}]
        else:
            ctx["notAcquired"] += [
                {"item": "Regione Liguria NC5 topographic database", "capability": "assets",
                 "reason": "The catalogue page offers a viewer, not a direct open download; licence and format were not verified, so it is not used. OSM remains the only source."},
                {"item": "2011 flood extent (Regione Liguria vector dataset)", "capability": "historicalHazards",
                 "reason": "No redistributable vector footprint identified; the preset is illustrative."},
                {"item": "Municipal plan 2017 attachments (assembly areas)", "capability": "evacuationZones",
                 "reason": "Not machine-readable open data; not digitised by hand."},
                {"item": "Tourism statistics", "capability": "tourism", "reason": "P2; not acquired."}]
    return ctx, extra_assets, extra_sources, caps, stats
