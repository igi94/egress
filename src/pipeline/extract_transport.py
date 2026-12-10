"""Stream a Geofabrik .osm.pbf once and keep transport infrastructure inside a territory's roadBounds.

Kept (only what is mapped in OpenStreetMap, nothing inferred):
  * railway lines in service (rail, light_rail, narrow_gauge) and railway stations / halts / tram stops
  * ferry terminals, harbours, piers, quays, marinas and mapped ferry route ways
  * aerodromes, heliports, helipads, runways and terminals
  * bus stations

Usage: extract_transport.py <territory> <pbf> <out.json>   (local only, never committed)
Relations are not read: ferry routes mapped only as relations are therefore not part of the dataset.
"""
import json
import sys
from pathlib import Path

import osmium

HERE = Path(__file__).parent
RAIL_LINES = {"rail", "light_rail", "narrow_gauge"}
RAIL_STOPS = {"station", "halt", "tram_stop"}
LINE_TAGS = ("railway", "service", "usage", "tunnel", "bridge", "name", "electrified", "passenger", "gauge")
FACILITY_TAGS = ("name", "operator", "network", "railway", "public_transport", "train", "ferry", "bus", "amenity",
                 "aeroway", "harbour", "landuse", "man_made", "leisure", "route", "iata", "icao", "access", "military",
                 "aerodrome:type", "aerodrome", "heliport:type", "emergency", "healthcare", "surface", "ele",
                 "disused", "abandoned", "seasonal", "building", "wheelchair", "website")


def inside(lat, lon, b):
    return b[0] <= lat <= b[2] and b[1] <= lon <= b[3]


def is_facility(t):
    return (t.get("railway") in RAIL_STOPS or t.get("amenity") in ("ferry_terminal", "bus_station")
            or t.get("aeroway") in ("aerodrome", "heliport", "helipad", "terminal", "runway")
            or t.get("harbour") == "yes" or t.get("landuse") == "harbour"
            or t.get("man_made") in ("pier", "quay") or t.get("leisure") == "marina"
            or t.get("route") == "ferry"
            or (t.get("public_transport") == "station"))


def extract(territory, path):
    cfg = json.loads((HERE / "territories.json").read_text())["territories"][territory]
    rb = cfg["roadBounds"]
    out = {"territory": territory, "bounds": rb, "railWays": [], "facilityNodes": [], "facilityWays": []}
    fp = osmium.FileProcessor(path, osmium.osm.NODE | osmium.osm.WAY).with_locations("sparse_mem_array")
    for o in fp:
        t = o.tags
        if o.is_node():
            if not o.location.valid() or not inside(o.location.lat, o.location.lon, rb):
                continue
            if is_facility(t):
                out["facilityNodes"].append({"id": o.id, "lat": round(o.location.lat, 7), "lon": round(o.location.lon, 7),
                                             "tags": {k: t[k] for k in FACILITY_TAGS if k in t}})
            continue
        rw = t.get("railway")
        fac = is_facility(t)
        if rw not in RAIL_LINES and not fac:
            continue
        try:
            pts = [(n.ref, n.lat, n.lon) for n in o.nodes]
        except osmium.InvalidLocationError:
            continue
        if not pts or not any(inside(la, lo, rb) for _, la, lo in pts):
            continue
        rows = [[r, round(la, 7), round(lo, 7)] for r, la, lo in pts]
        if rw in RAIL_LINES:
            out["railWays"].append({"id": o.id, "tags": {k: t[k] for k in LINE_TAGS if k in t}, "nodes": rows})
        if fac:
            out["facilityWays"].append({"id": o.id, "closed": pts[0][0] == pts[-1][0],
                                        "tags": {k: t[k] for k in FACILITY_TAGS if k in t}, "nodes": rows})
    return out


if __name__ == "__main__":
    data = extract(sys.argv[1], sys.argv[2])
    Path(sys.argv[3]).write_text(json.dumps(data, separators=(",", ":")))
    print({k: len(v) for k, v in data.items() if isinstance(v, list)})
