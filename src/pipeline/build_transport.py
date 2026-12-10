"""Build transport.json (rail network, stations, ports, airports, heliports, bus stations) for one territory.

Usage: build_transport.py <territory> [--extract data/work/<id>.transport.extract.json]
Reads the OSM transport extract (extract_transport.py) and the already built roads.json, and adds
`transport.json` to the package. roads/assets/population/scenarios are NOT rewritten. The manifest gains the
`transport` file, its checksum and capability, and a new datasetVersion (the road network is unchanged, so the
previous version stays listed in `compatibleRoadVersions` and old share links keep working).

Everything here is *mapped infrastructure*. Nothing about service, timetables, capacity or operator status is
inferred; the web app always labels results as theoretical availability.
"""
import argparse
import datetime
import hashlib
import json
from collections import Counter
from pathlib import Path

from build_assets import RoadIndex, confidence
from build_roads import scc_main
from geo import hav, inside

HERE = Path(__file__).parent
ROOT = HERE.parent.parent
OUT = ROOT / "web" / "data" / "territories"
ACCESS_MAX_M = 150           # transport sites are larger than buildings; the link method and metres stay recorded
RAIL_SNAP_M = 150            # station to rail line
SOURCE_ID = "osm"
MODES = ("rail", "water", "air", "bus")
# attributes copied from OSM (display and provenance only)
KEEP_ATTRS = ("operator", "network", "iata", "icao", "access", "military", "aerodrome:type", "aerodrome", "heliport:type",
              "surface", "ele", "seasonal", "emergency", "healthcare", "wheelchair", "website")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def dump(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")


def lifecycle_ok(t):
    return not any(t.get(k) in ("yes", "true") for k in ("disused", "abandoned")) and t.get("railway") not in (
        "disused", "abandoned", "construction", "proposed", "razed")


def classify(t):
    """-> (mode, kind) for a facility, or None if it is not a usable transport site."""
    if not lifecycle_ok(t):
        return None
    if t.get("railway") == "station":
        return "rail", "rail_station"
    if t.get("railway") == "halt":
        return "rail", "rail_halt"
    if t.get("amenity") == "ferry_terminal":
        return "water", "ferry_terminal"
    if t.get("amenity") == "bus_station":
        return "bus", "bus_station"
    a = t.get("aeroway")
    if a == "aerodrome":
        return "air", "aerodrome"
    if a == "heliport":
        return "air", "heliport"
    if a == "helipad":
        return "air", "helipad"
    if t.get("harbour") == "yes" or t.get("landuse") == "harbour":
        return "water", "harbour"
    if t.get("leisure") == "marina":
        return "water", "marina"
    if t.get("public_transport") == "station":
        if t.get("train") == "yes":
            return "rail", "rail_station"
        if t.get("ferry") == "yes":
            return "water", "ferry_terminal"
        if t.get("bus") == "yes":
            return "bus", "bus_station"
    return None


PRIORITY = {"rail_station": 0, "rail_halt": 1, "ferry_terminal": 0, "harbour": 1, "marina": 2, "bus_station": 0,
            "aerodrome": 0, "heliport": 1, "helipad": 2}
GROUP_RADIUS = {"rail_station": 200, "rail_halt": 200, "ferry_terminal": 400, "harbour": 400, "marina": 400,
                "bus_station": 150, "aerodrome": 1500, "heliport": 80, "helipad": 80}
GROUP = {"rail_station": "rail", "rail_halt": "rail", "ferry_terminal": "water", "harbour": "water", "marina": "water",
         "bus_station": "bus", "aerodrome": "aerodrome", "heliport": "heli", "helipad": "heli"}


def centroid(rows):
    return sum(r[1] for r in rows) / len(rows), sum(r[2] for r in rows) / len(rows)


def thin(rows, cap=60):
    if len(rows) <= cap:
        return rows
    step = len(rows) / cap
    return [rows[int(i * step)] for i in range(cap)]


def collect_facilities(ext, stats):
    recs = []
    for n in ext["facilityNodes"]:
        c = classify(n["tags"])
        if not c:
            stats["facilityRejected"] += 1
            continue
        recs.append({"id": f"node/{n['id']}", "mode": c[0], "kind": c[1], "lat": n["lat"], "lon": n["lon"],
                     "tags": n["tags"], "pts": [(n["lat"], n["lon"])]})
    lines = []
    for w in ext["facilityWays"]:
        t = w["tags"]
        rows = w["nodes"]
        if t.get("route") == "ferry":
            lines.append({"kind": "ferry_route", "id": f"way/{w['id']}", "name": t.get("name", ""),
                          "points": [[r[1], r[2]] for r in rows], "operator": t.get("operator", "")})
            continue
        if t.get("man_made") in ("pier", "quay") and not classify(t):
            lines.append({"kind": t["man_made"], "id": f"way/{w['id']}", "name": t.get("name", ""),
                          "points": [[r[1], r[2]] for r in rows]})
            continue
        if t.get("aeroway") == "runway":
            lines.append({"kind": "runway", "id": f"way/{w['id']}", "name": t.get("name", "") or t.get("ref", ""),
                          "points": [[r[1], r[2]] for r in rows]})
            continue
        c = classify(t)
        if not c:
            stats["facilityRejected"] += 1
            continue
        la, lo = centroid(rows)
        recs.append({"id": f"way/{w['id']}", "mode": c[0], "kind": c[1], "lat": la, "lon": lo, "tags": t,
                     "pts": [(r[1], r[2]) for r in thin(rows)]})
    return recs, lines


def merge_facilities(recs, stats):
    """Greedy clustering: records for the same site (a station node inside its platform area, a marina and its
    ferry terminal node, a helipad inside an aerodrome) become one transport node with all OSM ids listed."""
    order = sorted(recs, key=lambda r: (PRIORITY[r["kind"]], 0 if r["tags"].get("name") else 1, r["id"]))
    clusters = []
    for r in order:
        g = GROUP[r["kind"]]
        for c in clusters:
            if c["group"] != g and not (g in ("heli",) and c["group"] == "aerodrome"):
                continue
            radius = GROUP_RADIUS[c["kind"]]
            near = min(hav((r["lat"], r["lon"]), p) for p in c["pts"])
            if near <= radius:
                c["members"].append(r["id"])
                c["pts"] += r["pts"]
                for k in ("name",):
                    if not c["tags"].get(k) and r["tags"].get(k):
                        c["tags"] = {**c["tags"], k: r["tags"][k]}
                if g == "heli" and c["group"] == "aerodrome":
                    c["helipads"] += 1
                stats["facilityMerged"] += 1
                break
        else:
            clusters.append({**r, "group": g, "members": [r["id"]], "helipads": 0})
    return clusters


def build_rail(ext, bounds, stats):
    """Rail graph from railway ways in service. Nodes are OSM nodes; consecutive nodes of a way are joined by an
    undirected edge. Trimming keeps one node outside roadBounds so that a line leaving the area stays attached to
    the boundary (those outer nodes are the 'rail exits')."""
    index, nodes, edges, boundary = {}, [], {}, set()

    def node(ref, la, lo):
        if ref not in index:
            index[ref] = len(nodes)
            nodes.append([ref, round(la, 6), round(lo, 6)])
        return index[ref]

    for w in ext["railWays"]:
        t = w["tags"]
        if not lifecycle_ok(t):
            stats["railWayRejected:lifecycle"] += 1
            continue
        rows = w["nodes"]
        inn = [inside(r[1], r[2], bounds) for r in rows]
        flags = 0
        if t.get("tunnel") not in (None, "no"):
            flags |= 1
        if t.get("bridge") not in (None, "no"):
            flags |= 2
        if t.get("service") in ("yard", "siding", "spur", "crossover") or t.get("usage") in ("industrial", "military", "tourism", "test"):
            flags |= 4  # auxiliary: drawn, never counted as through-line continuity
        for j in range(len(rows) - 1):
            if not (inn[j] or inn[j + 1]):
                continue
            a, b = rows[j], rows[j + 1]
            u, v = node(a[0], a[1], a[2]), node(b[0], b[1], b[2])
            if u == v:
                continue
            if not inn[j]:
                boundary.add(u)
            if not inn[j + 1]:
                boundary.add(v)
            key = (min(u, v), max(u, v))
            length = round(hav((a[1], a[2]), (b[1], b[2])), 1)
            if key in edges:
                edges[key][3] &= flags  # a shared edge is auxiliary only if every way says so
                continue
            edges[key] = [key[0], key[1], length, flags]
    rows = sorted(edges.values())
    stats["railEdges"] = len(rows)
    stats["railNodes"] = len(nodes)
    stats["railAuxiliaryEdges"] = sum(1 for e in rows if e[3] & 4)
    stats["railTunnelEdges"] = sum(1 for e in rows if e[3] & 1)
    stats["railBridgeEdges"] = sum(1 for e in rows if e[3] & 2)
    stats["railKm"] = round(sum(e[2] for e in rows) / 1000, 1)
    return {"nodes": nodes, "edges": rows, "boundary": sorted(boundary)}


def nearest_rail(rail, grid, lat, lon):
    y, x = int(lat * 500), int(lon * 500)
    best = (float("inf"), None)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            for i in grid.get((y + dy, x + dx), ()):
                d = hav((lat, lon), (rail["nodes"][i][1], rail["nodes"][i][2]))
                if d < best[0]:
                    best = (d, i)
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("territory")
    ap.add_argument("--extract")
    args = ap.parse_args()
    tid = args.territory
    cfg = json.loads((HERE / "territories.json").read_text())["territories"][tid]
    out = OUT / tid
    ext = json.loads(Path(args.extract or ROOT / f"data/work/{tid}.transport.extract.json").read_text())
    roads = json.loads((out / "roads.json").read_text())
    assets = json.loads((out / "assets.json").read_text())["assets"]
    asset_ids = {a["id"] for a in assets}
    stats = Counter()
    bounds = cfg["roadBounds"]

    comp, sizes = scc_main(len(roads["nodes"]), roads["edges"])
    main_comp = max(sizes, key=sizes.get)
    idx = RoadIndex(roads["nodes"], comp, main_comp)

    recs, lines = collect_facilities(ext, stats)
    clusters = merge_facilities(recs, stats)
    rail = build_rail(ext, bounds, stats)

    # through-line graph (auxiliary yard/siding/spur edges excluded) and its components. Stations snap to the nearest
    # through-line node of every component within RAIL_SNAP_M (a double-track line is two components in OSM).
    adj = {}
    for u, v, _, f in rail["edges"]:
        if f & 4:
            continue
        adj.setdefault(u, []).append(v)
        adj.setdefault(v, []).append(u)
    comp_of, ncomp = {}, 0
    for s0 in adj:
        if s0 in comp_of:
            continue
        stack = [s0]
        comp_of[s0] = ncomp
        while stack:
            x = stack.pop()
            for y in adj[x]:
                if y not in comp_of:
                    comp_of[y] = ncomp
                    stack.append(y)
        ncomp += 1
    rgrid = {}
    for i in adj:
        rgrid.setdefault((int(rail["nodes"][i][1] * 500), int(rail["nodes"][i][2] * 500)), []).append(i)
    used = set(adj)

    nodes = []
    for c in sorted(clusters, key=lambda c: (c["mode"], c["id"])):
        t = c["tags"]
        if not inside(c["lat"], c["lon"], bounds):
            stats["facilityOutsideBounds"] += 1
            continue
        near = {}
        for la, lo in c["pts"]:
            d, i = idx.nearest(la, lo)
            if i is not None and d <= ACCESS_MAX_M:
                near[i] = min(d, near.get(i, d))
        method = "site outline vertex to nearest road node" if len(c["pts"]) > 1 else "point to nearest road node"
        links = [{"i": i, "metres": round(d), "method": method, "confidence": confidence(round(d), method)}
                 for i, d in sorted(near.items(), key=lambda kv: kv[1])][:3]
        node = {"id": c["id"], "mode": c["mode"], "kind": c["kind"], "name": t.get("name", ""),
                "lat": round(c["lat"], 6), "lon": round(c["lon"], 6), "sourceId": SOURCE_ID, "access": links}
        if len(c["members"]) > 1:
            node["osmIds"] = c["members"]
        attrs = {k: t[k] for k in KEEP_ATTRS if k in t}
        if c.get("helipads"):
            attrs["helipads_mapped"] = str(c["helipads"])
        if attrs:
            node["attrs"] = attrs
        if c["id"] in asset_ids:
            node["assetId"] = c["id"]
        if c["mode"] == "rail" and used:
            y0, x0 = int(c["lat"] * 500), int(c["lon"] * 500)
            best = {}
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    for i in rgrid.get((y0 + dy, x0 + dx), ()):
                        d = hav((c["lat"], c["lon"]), (rail["nodes"][i][1], rail["nodes"][i][2]))
                        k = comp_of[i]
                        if d <= RAIL_SNAP_M and (k not in best or d < best[k][0]):
                            best[k] = (d, i)
            if best:
                ordered = sorted(best.values())
                node["rail"] = {"i": ordered[0][1], "metres": round(ordered[0][0]), "method": "station point to nearest through-line rail node",
                                "also": [i for _, i in ordered[1:]]}
            else:
                stats["railStationNotOnThroughLine"] += 1
        nodes.append(node)
        stats[f"kind:{c['kind']}"] += 1
        stats["linkedToRoad" if links else "noRoadLink"] += 1
        if not links:
            stats[f"noRoadLink:{c['kind']}"] += 1

    # keep only lines that serve a mapped site: ferry routes touching a mapped water site, piers/quays/runways near one
    water_pts = [(n["lat"], n["lon"]) for n in nodes if n["mode"] == "water"]
    air_pts = [(n["lat"], n["lon"]) for n in nodes if n["mode"] == "air"]
    kept = []
    for l in lines:
        pts = l["points"]
        if l["kind"] == "ferry_route":
            ok = any(hav(tuple(p), w) <= 400 for p in (pts[0], pts[-1]) for w in water_pts)
        elif l["kind"] in ("pier", "quay"):
            ok = any(hav(tuple(pts[0]), w) <= 500 for w in water_pts)
        else:
            ok = any(hav(tuple(pts[0]), a) <= 3000 for a in air_pts)
        if ok and any(inside(p[0], p[1], bounds) for p in pts):
            l["points"] = [[round(p[0], 6), round(p[1], 6)] for p in pts]
            kept.append(l)
        else:
            stats[f"lineDropped:{l['kind']}"] += 1
    stats["lines"] = len(kept)

    bset = set(rail["boundary"])
    members = {}
    for i, k in comp_of.items():
        members.setdefault(k, []).append(i)
    stats["railThroughComponents"] = len(members)
    stats["railThroughComponents:reachBoundary"] = sum(1 for m in members.values() if any(i in bset for i in m))
    stats["railStationsOnThroughLine"] = sum(1 for n in nodes if n.get("rail"))

    doc = {"schemaVersion": 1, "source": "OpenStreetMap contributors (ODbL 1.0)", "sourceId": SOURCE_ID,
           "bbox": bounds, "nodes": nodes, "rail": rail, "lines": kept,
           "notes": ["Mapped infrastructure only. A mapped station, terminal, aerodrome or helipad does not imply a running service, "
                     "schedule, capacity, vehicle availability, permission to use it or a safe destination.",
                     "Rail edges join consecutive OSM nodes of railway=rail|light_rail|narrow_gauge ways not tagged disused, abandoned, construction or proposed. "
                     "Edges tagged yard, siding, spur or industrial/military/tourism/test usage are auxiliary and never count as through-line continuity.",
                     "Ferry route ways are kept only if an end lies within 400 m of a mapped water site; relation-only routes are not read.",
                     "Road links use the same main strongly connected component and rule as assets, with a 150 m limit for large sites."]}
    dump(out / "transport.json", doc)

    # manifest + sources
    mf = json.loads((out / "manifest.json").read_text())
    mf["files"]["transport"] = "transport.json"
    mf["checksums"]["transport.json"] = sha256_file(out / "transport.json")
    quality = json.loads((out / "quality.json").read_text())
    quality["transport"] = dict(stats)
    dump(out / "quality.json", quality)
    mf["checksums"]["quality.json"] = sha256_file(out / "quality.json")
    cap = "available" if nodes or rail["edges"] else "unavailable"
    mf["capabilities"]["transport"] = cap
    old = mf["datasetVersion"]
    others = [mf["checksums"][f] for f in sorted(mf["checksums"]) if f != "quality.json"]
    ver = datetime.date.today().isoformat() + "-" + hashlib.sha256("".join(others).encode()).hexdigest()[:8]
    if ver != old:
        compat = [v for v in dict.fromkeys(mf.get("compatibleRoadVersions", []) + [old]) if v != ver]
        mf["compatibleRoadVersions"] = compat
        mf["datasetVersion"] = ver
    dump(out / "manifest.json", mf)
    print(json.dumps(dict(stats), indent=1))
    print("nodes", len(nodes), "rail", len(rail["nodes"]), len(rail["edges"]), "lines", len(kept), "version", mf["datasetVersion"])


if __name__ == "__main__":
    main()
