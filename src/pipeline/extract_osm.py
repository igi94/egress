"""Stream a Geofabrik .osm.pbf (or .osm) once and keep what intersects a territory's bounds.

Output (JSON, local only, never committed): drivable ways with node coordinates, tagged nodes and
asset-candidate ways. Usage: extract_osm.py <territory> <pbf> <out.json>
"""
import json
import sys
from pathlib import Path

import osmium

HERE = Path(__file__).parent
HIGHWAY_TAGS = ("highway", "name", "ref", "oneway", "junction", "maxspeed", "access", "motor_vehicle",
                "vehicle", "service", "bridge", "tunnel", "ford", "barrier")
POI_KEYS = ("amenity", "shop", "tourism", "building", "emergency", "railway", "public_transport",
            "healthcare", "office", "highway", "bridge", "name", "entrance", "man_made", "leisure")
DRIVABLE = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential",
            "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link",
            "living_street", "service"}


def inside(lat, lon, b):
    return b[0] <= lat <= b[2] and b[1] <= lon <= b[3]


def extract(territory, path):
    cfg = json.loads((HERE / "territories.json").read_text())["territories"][territory]
    rb, ab = cfg["roadBounds"], cfg["analysisBounds"]
    out = {"territory": territory, "ways": [], "poiNodes": [], "poiWays": [], "entrances": {}}
    fp = osmium.FileProcessor(path, osmium.osm.NODE | osmium.osm.WAY).with_locations("sparse_mem_array")
    for o in fp:
        if o.is_node():
            if not o.location.valid() or not inside(o.location.lat, o.location.lon, ab):
                continue
            t = o.tags
            if t.get("entrance"):
                out["entrances"][o.id] = [o.location.lat, o.location.lon]
            if any(k in t for k in ("amenity", "shop", "tourism", "emergency", "railway", "public_transport", "healthcare")):
                out["poiNodes"].append({"id": o.id, "lat": o.location.lat, "lon": o.location.lon,
                                        "tags": {k: t[k] for k in POI_KEYS if k in t}})
            continue
        t = o.tags
        hw = t.get("highway")
        pts = []
        try:
            pts = [(n.ref, n.lat, n.lon) for n in o.nodes]
        except osmium.InvalidLocationError:
            continue
        if not pts:
            continue
        if hw in DRIVABLE:
            if any(inside(la, lo, rb) for _, la, lo in pts):
                out["ways"].append({"id": o.id, "tags": {k: t[k] for k in HIGHWAY_TAGS if k in t},
                                    "nodes": [[r, round(la, 7), round(lo, 7)] for r, la, lo in pts]})
        if any(inside(la, lo, ab) for _, la, lo in pts) and (
                t.get("building") or t.get("amenity") or t.get("shop") or t.get("tourism") or t.get("emergency")
                or t.get("railway") in ("station", "halt") or t.get("public_transport") == "station"
                or (hw in DRIVABLE and t.get("bridge") not in (None, "no"))):
            out["poiWays"].append({"id": o.id, "tags": {k: t[k] for k in POI_KEYS if k in t},
                                   "nodes": [[r, round(la, 7), round(lo, 7)] for r, la, lo in pts]})
    return out


if __name__ == "__main__":
    data = extract(sys.argv[1], sys.argv[2])
    Path(sys.argv[3]).write_text(json.dumps(data, separators=(",", ":")))
    print({k: len(v) for k, v in data.items() if isinstance(v, (list, dict))})
