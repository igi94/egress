import xml.etree.ElementTree as ET, math, json, re, sys
from collections import defaultdict, deque

DRIVABLE = {"motorway","trunk","primary","secondary","tertiary","unclassified","residential",
            "motorway_link","trunk_link","primary_link","secondary_link","tertiary_link","living_street","service"}
DEFAULT_MPH = {"motorway":65,"trunk":55,"primary":45,"secondary":40,"tertiary":35,"unclassified":30,
               "residential":25,"living_street":10,"service":15}

def hav(a, b):
    R = 6371000.0
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dphi = p2 - p1
    dl = math.radians(b[1] - a[1])
    h = math.sin(dphi/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2
    return 2*R*math.asin(math.sqrt(h))

def speed_mps(tags, hw):
    ms = tags.get("maxspeed")
    mph = None
    if ms:
        m = re.match(r"\s*(\d+)\s*(mph)?", ms)
        if m:
            v = int(m.group(1))
            mph = v if (m.group(2) or True) else v   # US data: bare numbers are mph
    if mph is None:
        base = hw.replace("_link", "")
        mph = DEFAULT_MPH.get(base, 25)
        if hw.endswith("_link"): mph = min(mph, 25)
    return mph * 0.44704

def load(path):
    coords, ways = {}, []
    for ev, el in ET.iterparse(path, events=("end",)):
        if el.tag == "node":
            coords[int(el.get("id"))] = (float(el.get("lat")), float(el.get("lon")))
        elif el.tag == "way":
            tags = {t.get("k"): t.get("v") for t in el.findall("tag")}
            hw = tags.get("highway")
            if hw in DRIVABLE and tags.get("access") not in ("private","no"):
                ways.append((int(el.get("id")), [int(n.get("ref")) for n in el.findall("nd")], tags))
            el.clear()
        elif el.tag == "relation":
            el.clear()
    return coords, ways

def build(path):
    coords, ways = load(path)
    edges = []  # (u, v, way_id, hw, name, length, speed, oneway)
    for wid, nds, tags in ways:
        hw = tags["highway"]; name = tags.get("name", "")
        ow = tags.get("oneway", "")
        rev = ow == "-1"
        fwd_only = ow in ("yes", "1", "true") or tags.get("junction") == "roundabout"
        sp = speed_mps(tags, hw)
        nds = [n for n in nds if n in coords]
        for a, b in zip(nds, nds[1:]):
            L = hav(coords[a], coords[b])
            if L == 0: continue
            if rev:
                edges.append((b, a, wid, hw, name, L, sp))
            elif fwd_only:
                edges.append((a, b, wid, hw, name, L, sp))
            else:
                edges.append((a, b, wid, hw, name, L, sp))
                edges.append((b, a, wid, hw, name, L, sp))
    # largest strongly-connected-ish: use weakly connected component for MVP
    adj = defaultdict(set)
    for u, v, *_ in edges:
        adj[u].add(v); adj[v].add(u)
    seen, best = set(), set()
    for s in adj:
        if s in seen: continue
        comp, q = {s}, deque([s]); seen.add(s)
        while q:
            x = q.popleft()
            for y in adj[x]:
                if y not in seen:
                    seen.add(y); comp.add(y); q.append(y)
        if len(comp) > len(best): best = comp
    edges = [e for e in edges if e[0] in best and e[1] in best]
    nodes = {n: coords[n] for n in best}
    return nodes, edges

if __name__ == "__main__":
    nodes, edges = build(sys.argv[1])
    deg = defaultdict(int)
    for u, v, *_ in edges: deg[u] += 1; deg[v] += 1
    inter = sum(1 for n in nodes if deg[n] != 4 and True)
    print("nodes", len(nodes), "directed edges", len(edges))
    from collections import Counter
    print(Counter(e[3] for e in edges))
    print("total km", round(sum(e[5] for e in edges)/2000, 1))
    lats = [c[0] for c in nodes.values()]; lons = [c[1] for c in nodes.values()]
    print("bbox", min(lats), min(lons), max(lats), max(lons))
