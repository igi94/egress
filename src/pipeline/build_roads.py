"""Build the directed vehicular road graph for one territory from an extract_osm.py output."""
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

from geo import hav, inside

HERE = Path(__file__).parent
MPH = 0.44704
KMH = 1 / 3.6
# Assumed free-flow speeds when OSM has no usable maxspeed. They are modelling assumptions, not legal limits.
DEFAULT_KMH = {
    "US": {"motorway": 65 * 1.609, "trunk": 55 * 1.609, "primary": 45 * 1.609, "secondary": 40 * 1.609,
           "tertiary": 35 * 1.609, "unclassified": 30 * 1.609, "residential": 25 * 1.609,
           "living_street": 10 * 1.609, "service": 15 * 1.609},
    "IT": {"motorway": 110, "trunk": 90, "primary": 70, "secondary": 60, "tertiary": 50,
           "unclassified": 40, "residential": 30, "living_street": 10, "service": 20},
}
NAMED_LIMITS = {"IT:urban": 50, "IT:rural": 90, "IT:motorway": 130, "IT:trunk": 110, "walk": 7, "IT:living_street": 20}
BLOCKED_ACCESS = {"no", "private", "agricultural", "forestry", "delivery"}
ALLOW = {"yes", "designated", "destination", "permissive", "customers"}
EXIT_CLASSES = {"motorway", "trunk", "primary", "secondary", "tertiary"}  # public through roads only
SKIP_SERVICE = {"parking_aisle", "driveway", "drive-through", "emergency_access"}


def parse_speed(tags, hw, country, unit, notes):
    ms = tags.get("maxspeed")
    if ms:
        s = ms.strip()
        if s in NAMED_LIMITS:
            return NAMED_LIMITS[s] * KMH, "maxspeed"
        m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(mph|km/h|kmh)?", s, re.I)
        if m:
            v = float(m.group(1))
            u = (m.group(2) or ("mph" if unit == "mph" else "kmh")).lower()
            if m.group(2) is None:
                notes["bareMaxspeedUnit:" + u] += 1
            if v > 0:
                return v * (MPH if u == "mph" else KMH), "maxspeed"
        notes["unparsedMaxspeed"] += 1
    base = hw.replace("_link", "")
    kmh = DEFAULT_KMH[country].get(base, DEFAULT_KMH[country]["residential"])
    if hw.endswith("_link"):
        kmh = min(kmh * 0.7, 40)
    return kmh * KMH, "default"


def oneway(tags, hw):
    ow = tags.get("oneway", "")
    if ow in ("yes", "true", "1"):
        return 1
    if ow == "-1":
        return -1
    if ow == "no":
        return 0
    if tags.get("junction") in ("roundabout", "circular") or hw in ("motorway", "motorway_link"):
        return 1
    return 0


def allowed(tags, notes):
    hw = tags["highway"]
    if hw == "service" and tags.get("service") in SKIP_SERVICE:
        notes["excluded:service-subtype"] += 1
        return False
    for key in ("motor_vehicle", "vehicle"):
        if tags.get(key) in BLOCKED_ACCESS:
            notes["excluded:" + key] += 1
            return False
    if tags.get("access") in BLOCKED_ACCESS and tags.get("motor_vehicle") not in ALLOW:
        notes["excluded:access"] += 1
        return False
    if tags.get("oneway") in ("reversible", "alternating"):
        notes["twoWayAssumedForReversible"] += 1
    return True


def scc_main(n, edges):
    """Largest strongly connected component (iterative Kosaraju); returns (labels, sizes)."""
    out = defaultdict(list)
    inc = defaultdict(list)
    for u, v, *_ in edges:
        out[u].append(v)
        inc[v].append(u)
    seen, order = [False] * n, []
    for s in range(n):
        if seen[s]:
            continue
        stack = [(s, iter(out[s]))]
        seen[s] = True
        while stack:
            x, it = stack[-1]
            for y in it:
                if not seen[y]:
                    seen[y] = True
                    stack.append((y, iter(out[y])))
                    break
            else:
                order.append(x)
                stack.pop()
    comp, c = [-1] * n, 0
    for s in reversed(order):
        if comp[s] >= 0:
            continue
        comp[s] = c
        st = [s]
        while st:
            x = st.pop()
            for y in inc[x]:
                if comp[y] < 0:
                    comp[y] = c
                    st.append(y)
        c += 1
    return comp, Counter(comp)


def side_of(lat, lon, b):
    d = {"S": lat - b[0], "N": b[2] - lat, "W": lon - b[1], "E": b[3] - lon}
    # degrees of longitude are shorter than latitude; scale for a fair nearest-edge comparison
    d["W"] *= 0.8
    d["E"] *= 0.8
    return min(d, key=d.get)


def build(extract, cfg):
    rb, country, unit = cfg["roadBounds"], cfg["country"], cfg["speedUnit"]
    notes = Counter()
    coords, edges, wayids, exits_raw = {}, [], [], []
    highways, names = [], []
    hw_idx, name_idx = {}, {"": 0}
    names.append("")

    def hwi(h):
        if h not in hw_idx:
            hw_idx[h] = len(highways)
            highways.append(h)
        return hw_idx[h]

    def ni(s):
        if s not in name_idx:
            name_idx[s] = len(names)
            names.append(s)
        return name_idx[s]

    for way in extract["ways"]:
        t = way["tags"]
        if not allowed(t, notes):
            continue
        hw = t["highway"]
        speed, speed_src = parse_speed(t, hw, country, unit, notes)
        notes["speed:" + speed_src] += 1
        ow = oneway(t, hw)
        label = t.get("name") or t.get("ref") or ""
        nodes = way["nodes"]
        for rid, la, lo in nodes:
            coords[rid] = (la, lo)
        flags = [inside(la, lo, rb) for _, la, lo in nodes]
        for a in range(len(nodes) - 1):
            if not (flags[a] and flags[a + 1]):
                continue
            (ra, la, loa), (rb_, lb, lob) = nodes[a], nodes[a + 1]
            if ra == rb_:
                notes["zeroLengthSkipped"] += 1
                continue
            length = hav((la, loa), (lb, lob))
            if length < 0.5:
                notes["zeroLengthSkipped"] += 1
                continue
            e = (ra, rb_, length, speed, hwi(hw), ni(label), way["id"])
            if ow >= 0:
                edges.append(e)
            if ow <= 0:
                edges.append((rb_, ra, length, speed, e[4], e[5], way["id"]))
        # boundary crossings with a continuation outside the routed area
        if hw.replace("_link", "") in EXIT_CLASSES:
            for a in range(len(nodes) - 1):
                for inner, outer, step in ((a, a + 1, 1), (a + 1, a, -1)):
                    if flags[inner] and not flags[outer]:
                        run, prev, j = 0.0, nodes[inner], outer
                        while 0 <= j < len(nodes) and run < 400:
                            run += hav((prev[1], prev[2]), (nodes[j][1], nodes[j][2]))
                            prev, j = nodes[j], j + step
                        exits_raw.append((nodes[inner][0], nodes[inner][1], nodes[inner][2], label, hw, way["id"], run, ow))

    used = sorted({e[0] for e in edges} | {e[1] for e in edges})
    index = {osm: i for i, osm in enumerate(used)}
    nodes_out = [[osm, round(coords[osm][0], 6), round(coords[osm][1], 6)] for osm in used]
    sorted_edges = sorted(edges, key=lambda e: (e[6], index[e[0]], index[e[1]]))
    edge_rows = [[index[e[0]], index[e[1]], round(e[2], 1), round(e[3], 2), e[4], e[5]] for e in sorted_edges]
    way_ids = [e[6] for e in sorted_edges]

    comp, sizes = scc_main(len(used), edge_rows)
    main = max(sizes, key=sizes.get)
    # exits: real boundary crossings, drivable both ways through the main strongly connected component
    exits, seen_exit, rejected = [], [], Counter()
    for osm, la, lo, label, hw, wid, run, ow in sorted(exits_raw, key=lambda x: (x[5], x[0])):
        i = index.get(osm)
        if i is None:
            continue
        if run < 300:
            rejected["short-continuation(<300m)"] += 1
            continue
        if comp[i] != main:
            rejected["not-in-main-component"] += 1
            continue
        if any(hav((la, lo), (p[0], p[1])) < 80 and p[2] == label for p in seen_exit):
            rejected["duplicate-within-80m"] += 1
            continue
        seen_exit.append((la, lo, label))
        exits.append([i, side_of(la, lo, rb), label, wid, hw])

    deg = Counter()
    for u, v, *_ in edge_rows:
        deg[u] += 1
        deg[v] += 1
    comps_outside = sum(c for k, c in sizes.items() if k != main)
    stats = {
        "nodes": len(nodes_out), "directedEdges": len(edge_rows),
        "physicalKm": round(sum(e[2] for e in edge_rows) / 2000, 1),
        "highwayClasses": dict(Counter(highways[e[4]] for e in edge_rows)),
        "stronglyConnectedComponents": len(sizes), "mainComponentNodes": sizes[main],
        "nodesOutsideMainComponent": comps_outside,
        "exits": len(exits), "exitsRejected": dict(rejected), "notes": dict(notes),
    }
    graph = {
        "nodes": nodes_out, "names": names, "highways": highways, "edges": edge_rows,
        "edgeWayIds": way_ids, "exits": exits,
    }
    return graph, stats, comp, main


if __name__ == "__main__":
    import sys
    cfg = json.loads((HERE / "territories.json").read_text())["territories"][sys.argv[1]]
    g, s, *_ = build(json.loads(Path(sys.argv[2]).read_text()), cfg)
    print(json.dumps(s, indent=1))
