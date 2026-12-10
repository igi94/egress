"""Build assets.json (mapped sites with explicit road access) for one territory."""
from collections import Counter, defaultdict

from shapely.geometry import Point, Polygon
from shapely.strtree import STRtree

from geo import hav, inside

# (tag key, value) -> kind. Order of PRECEDENCE decides the kind of a record with several roles.
AMENITY = {"hospital": "hospital", "clinic": "clinic", "doctors": "clinic", "pharmacy": "pharmacy",
           "school": "school", "kindergarten": "school", "fuel": "fuel", "fire_station": "responder",
           "police": "responder", "ambulance_station": "responder"}
PRECEDENCE = ["responder", "hospital", "clinic", "pharmacy", "school", "fuel", "supermarket", "station",
              "hotel", "bridge", "building"]
ACCESS_MAX_M = 100


def kinds_of(t):
    kinds = []
    if t.get("amenity") in AMENITY:
        kinds.append(AMENITY[t["amenity"]])
    if t.get("healthcare") in ("hospital", "clinic", "doctor") and not kinds:
        kinds.append("hospital" if t["healthcare"] == "hospital" else "clinic")
    if t.get("emergency") in ("ambulance_station", "fire_station") :
        kinds.append("responder")
    if t.get("shop") in ("supermarket", "convenience"):
        kinds.append("supermarket")
    if t.get("tourism") in ("hotel", "motel", "guest_house", "hostel", "camp_site", "apartment"):
        kinds.append("hotel")
    if t.get("railway") in ("station", "halt") or t.get("public_transport") == "station":
        kinds.append("station")
    if t.get("highway") and t.get("bridge") not in (None, "no"):
        kinds.append("bridge")
    if t.get("building") not in (None, "no"):
        kinds.append("building")
    return kinds


def top_kind(kinds):
    return min(kinds, key=PRECEDENCE.index) if kinds else None


class RoadIndex:
    """Grid over road nodes of the main strongly connected component (preferred access targets)."""

    def __init__(self, nodes, comp, main):
        self.nodes, self.grid, self.any = nodes, defaultdict(list), defaultdict(list)
        for i, (_, lat, lon) in enumerate(nodes):
            cell = (int(lat * 500), int(lon * 500))
            self.any[cell].append(i)
            if comp[i] == main:
                self.grid[cell].append(i)

    def nearest(self, lat, lon, use_any=False):
        src = self.any if use_any else self.grid
        y, x = int(lat * 500), int(lon * 500)
        best = (float("inf"), None)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for i in src.get((y + dy, x + dx), ()):
                    d = hav((lat, lon), (self.nodes[i][1], self.nodes[i][2]))
                    if d < best[0]:
                        best = (d, i)
        return best


def confidence(metres, method):
    if method == "mapped road node":
        return "mapped"
    return "high" if metres <= 30 else "medium" if metres <= 60 else "low"


def build(extract, graph, comp, main, cfg, source_id="osm"):
    ab = cfg["analysisBounds"]
    idx = RoadIndex(graph["nodes"], comp, main)
    osm_to_i = {n[0]: i for i, n in enumerate(graph["nodes"])}
    stats = Counter()
    records = []  # dicts before access linking

    polys, poly_rec = [], []
    for w in extract["poiWays"]:
        kinds = kinds_of(w["tags"])
        if not kinds:
            continue
        pts = [(la, lo) for _, la, lo in w["nodes"]]
        refs = [r for r, _, _ in w["nodes"]]
        if "bridge" in kinds:
            bridge_len = sum(hav(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
            if bridge_len < 20 and "building" not in kinds:
                stats["bridgeTooShort(<20m)"] += 1
                kinds.remove("bridge")
                if not kinds:
                    continue
        lat = sum(p[0] for p in pts) / len(pts)
        lon = sum(p[1] for p in pts) / len(pts)
        if not inside(lat, lon, ab):
            continue
        rec = {"id": f"way/{w['id']}", "tags": w["tags"], "kinds": kinds, "lat": lat, "lon": lon,
               "refs": refs, "pts": pts, "closed": refs[0] == refs[-1] and len(refs) >= 4}
        records.append(rec)
        if rec["closed"] and "building" in kinds:
            polys.append(Polygon([(lo, la) for la, lo in pts]).buffer(0))
            poly_rec.append(rec)
    tree = STRtree(polys) if polys else None

    for nd in extract["poiNodes"]:
        kinds = kinds_of(nd["tags"])
        if not kinds:
            continue
        rec = {"id": f"node/{nd['id']}", "tags": nd["tags"], "kinds": kinds, "lat": nd["lat"], "lon": nd["lon"],
               "refs": [nd["id"]], "pts": [(nd["lat"], nd["lon"])], "closed": False}
        host = None
        if tree is not None:
            for j in tree.query(Point(nd["lon"], nd["lat"])):
                if polys[j].contains(Point(nd["lon"], nd["lat"])):
                    host = poly_rec[j]
                    break
        if host is not None:
            host["kinds"] = sorted(set(host["kinds"] + kinds), key=PRECEDENCE.index)
            if rec["tags"].get("name") and not host["tags"].get("name"):
                host["tags"] = {**host["tags"], "name": rec["tags"]["name"]}
            stats["nodePoiMergedIntoBuilding"] += 1
            continue
        records.append(rec)

    entrances = {int(k): v for k, v in extract["entrances"].items()}
    assets = []
    for rec in sorted(records, key=lambda r: r["id"]):
        kind = top_kind(rec["kinds"])
        refs = rec["refs"]
        links = []
        if kind == "bridge":
            ends = [refs[0], refs[-1]]
            for r in ends:
                if r in osm_to_i:
                    links.append((0, osm_to_i[r], "mapped road node"))
        else:
            direct = [(0, osm_to_i[r], "mapped road node") for r in refs if r in osm_to_i and comp[osm_to_i[r]] == main]
            if direct:
                links = sorted(direct)[:2]
        if not links:
            seeds = [entrances[r] for r in refs if r in entrances] if kind != "bridge" else []
            method = "entrance to nearest road node" if seeds else "footprint centre to nearest road node"
            if kind == "bridge":
                seeds, method = [rec["pts"][0], rec["pts"][-1]], "bridge end to nearest road node"
            elif not seeds:
                seeds = [(rec["lat"], rec["lon"])]
            near = {}
            for la, lo in seeds:
                d, i = idx.nearest(la, lo)
                if i is not None and d <= ACCESS_MAX_M:
                    near[i] = min(d, near.get(i, d))
            links = [(round(d), i, method) for i, d in sorted(near.items(), key=lambda kv: kv[1])][:2]
        if not links:
            d, i = idx.nearest(rec["lat"], rec["lon"], use_any=True)
            stats["unlinked:nearest-node-outside-main-component" if i is not None and d <= ACCESS_MAX_M else "unlinked:no-node-within-100m"] += 1
        t = rec["tags"]
        assets.append({
            "id": rec["id"], "kind": kind, "roles": rec["kinds"] if len(rec["kinds"]) > 1 else None,
            "name": t.get("name", ""), "lat": round(rec["lat"], 6), "lon": round(rec["lon"], 6),
            "building": "building" in rec["kinds"], "sourceId": source_id,
            "access": [{"i": i, "metres": m, "method": meth, "confidence": confidence(m, meth)} for m, i, meth in links],
        })
        stats["kind:" + kind] += 1
        for l in links:
            stats["accessMethod:" + l[2]] += 1
    for a in assets:
        if a["roles"] is None:
            del a["roles"]
    stats["total"] = len(assets)
    stats["linked"] = sum(1 for a in assets if a["access"])
    return assets, dict(stats)


def link_supplementary(extra, graph, comp, main):
    """Attach road access to supplementary point assets (non-OSM sources) with the same rule as OSM points."""
    idx = RoadIndex(graph["nodes"], comp, main)
    stats = Counter()
    for a in extra:
        d, i = idx.nearest(a["lat"], a["lon"])
        m = round(d)
        a["access"] = [{"i": i, "metres": m, "method": "point to nearest road node", "confidence": confidence(m, "point")}] \
            if i is not None and d <= ACCESS_MAX_M else []
        a.pop("tags", None)
        if a.get("roles") is None:
            a.pop("roles", None)
        stats["kind:" + a["kind"]] += 1
        stats["linked" if a["access"] else "unlinked"] += 1
    return dict(stats)
