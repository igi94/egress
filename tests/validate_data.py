"""Dataset integrity checks for every territory package in web/data. Standard library only.

Run from the repository root:  python3 tests/validate_data.py
Exits non-zero on any failure. Checks structure and internal consistency; it does not certify real-world accuracy.
"""
import hashlib
import json
import math
import re
import sys
from pathlib import Path

DATA = Path("web/data")
fails = []


def check(cond, msg):
    if not cond:
        fails.append(msg)


def load(p):
    return json.loads(Path(p).read_text())


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


catalog = load(DATA / "catalog.json")
check(catalog["schemaVersion"] == 1 and catalog["territories"], "catalog schema")
for t in catalog["territories"]:
    tid = t["id"]
    d = DATA / Path(t["manifest"]).parent
    m = load(DATA / t["manifest"])
    P = lambda msg: f"[{tid}] {msg}"
    check(m["schemaVersion"] == 1 and m["territoryId"] == tid, P("manifest identity"))
    check(re.fullmatch(r"\d{4}-\d\d-\d\d-[0-9a-f]{8}", m["datasetVersion"]), P("datasetVersion format"))
    for key in ("roadBounds", "analysisBounds"):
        s, w, n, e = m[key]
        check(-90 <= s < n <= 90 and -180 <= w < e <= 180, P(key + " valid"))
    for name, f in m["files"].items():
        check(re.fullmatch(r"[a-z0-9_.-]+\.json", f) and (d / f).exists(), P(f"file {name} exists and has a safe name"))
        if f in m["checksums"] and (d / f).exists():
            check(sha(d / f) == m["checksums"][f], P(f"checksum {f}"))
    for cap in ("roadRouting", "assets", "population"):
        check(m["capabilities"].get(cap) in ("available", "partial", "unavailable"), P("capability " + cap))

    g = load(d / m["files"]["roads"])
    N, E = len(g["nodes"]), len(g["edges"])
    check(N > 100 and E > 100, P("graph not empty"))
    check(len({n[0] for n in g["nodes"]}) == N, P("unique OSM node ids"))
    s, w, n, e = m["roadBounds"]
    check(all(s <= la <= n and w <= lo <= e for _, la, lo in g["nodes"]), P("nodes inside roadBounds"))
    check(len(g["edgeWayIds"]) == E, P("edgeWayIds parallel to edges"))
    bad = 0
    pairs = set()
    for k, (u, v, ln, sp, hw, nm) in enumerate(g["edges"]):
        ok = 0 <= u < N and 0 <= v < N and u != v and ln > 0 and sp > 0 and math.isfinite(ln) and math.isfinite(sp) \
            and 0 <= hw < len(g["highways"]) and 0 <= nm < len(g["names"]) and ln < 5000 and 0.5 < sp < 45
        bad += not ok
        key = (u, v, g["edgeWayIds"][k])
        check(key not in pairs, P(f"duplicate directed edge {key}"))
        pairs.add(key)
    check(bad == 0, P(f"{bad} invalid edges (index/length/speed)"))
    check(g["exits"], P("has exits"))
    for ex in g["exits"]:
        check(0 <= ex[0] < N and ex[1] in "NSEW", P(f"exit valid {ex}"))
    check(len({e[0] for e in g["exits"]}) == len(g["exits"]), P("unique exit nodes"))

    a = load(d / m["files"]["assets"])["assets"]
    ids = [x["id"] for x in a]
    check(len(set(ids)) == len(ids), P("unique asset ids"))
    for x in a:
        check(x["kind"] and math.isfinite(x["lat"]) and math.isfinite(x["lon"]), P(f"asset {x['id']} fields"))
        for l in x["access"]:
            check(0 <= l["i"] < N and 0 <= l["metres"] <= 100 and l["method"], P(f"asset {x['id']} access"))
        check(len({l["i"] for l in x["access"]}) == len(x["access"]), P(f"asset {x['id']} duplicate access"))

    pop = load(d / m["files"]["population"])
    check(len({z["id"] for z in pop}) == len(pop), P("unique zone ids"))
    seen_nodes = {}
    for z in pop:
        check(z["population"] is None or (isinstance(z["population"], int) and z["population"] >= 0), P(f"zone {z['id']} population"))
        check(z["referenceYear"] and z["sourceId"], P(f"zone {z['id']} provenance"))
        for j in z["junctions"]:
            check(0 <= j < N, P("zone junction index"))
            check(seen_nodes.setdefault(j, z["id"]) == z["id"], P(f"junction {j} in two zones"))
        for poly in z["polygons"]:
            for ring in poly:
                check(len(ring) >= 4 and ring[0] == ring[-1], P(f"zone {z['id']} ring closed"))

    src = load(d / m["files"]["sources"])
    sid = {s["id"] for s in src}
    for s_ in src:
        for field in ("publisher", "title", "url", "license", "attribution", "redistributable", "status", "limitations"):
            check(field in s_, P(f"source {s_['id']} missing {field}"))
        check(s_.get("usage") in ("data", "reference"), P(f"source {s_['id']} usage"))
        if s_.get("usage") == "data":
            check(s_.get("redistributable") is True, P(f"source {s_['id']} embedded data must be redistributable"))
        check(not re.search(r"(key|token|secret)=", json.dumps(s_), re.I), P("no secrets in sources"))
    check("osm" in sid, P("osm source listed"))

    sc = load(d / m["files"]["scenarios"])
    check(len(sc) == 4 and len({s_["id"] for s_ in sc}) == 4, P("3 presets + blank, unique ids"))
    check(sum(s_["type"] == "blank" for s_ in sc) == 1, P("exactly one blank"))
    for s_ in sc:
        check(s_["type"] in ("historically-inspired", "hypothetical", "blank"), P(f"scenario {s_['id']} type"))
        if s_["type"] == "blank":
            check(s_["origin"] is None and not s_["hazards"], P("blank is empty"))
        else:
            check(s_["origin"] and s_["hazards"] and s_["assumptions"] and "sourceIds" in s_, P(f"scenario {s_['id']} documented"))
            check(all(i in sid for i in s_["sourceIds"]), P(f"scenario {s_['id']} sourceIds exist"))
            if s_["type"] == "historically-inspired":
                check(s_.get("referenceDate"), P(f"scenario {s_['id']} needs referenceDate"))
        for h in s_["hazards"]:
            check(h["kind"] in ("fire", "zone", "flood", "roadname"), P(f"hazard kind {h['kind']}"))
            if h.get("curve"):
                an = h["curve"]["anchors"]
                check(h["kind"] in ("fire", "zone", "flood") and 3 <= len(an) <= 60 and all(m["roadBounds"][0] <= a["p"][0] <= m["roadBounds"][2] and m["roadBounds"][1] <= a["p"][1] <= m["roadBounds"][3] for a in an), P(f"scenario {s_['id']} custom shape valid and inside roadBounds"))
            if h["kind"] == "roadname":
                check(h["name"] in g["names"], P(f"road name {h['name']!r} exists in graph"))

    # context.json: every metric/layer cites a known source; data gaps carry a reason; capabilities agree with content
    ctx = load(d / m["files"]["context"])
    sids = {x["id"] for x in src}
    check(ctx["territoryId"] == tid, P("context territory"))
    for mt in ctx["metrics"]:
        check(mt["sourceId"] in sids and mt["derivation"] and mt["period"] and isinstance(mt["value"], (int, float)), P(f"metric {mt['id']} provenance"))
    check(len({mt["id"] for mt in ctx["metrics"]}) == len(ctx["metrics"]), P("unique metric ids"))
    for ly in ctx["layers"]:
        check(ly["sourceId"] in sids and ly["note"] and ly["polygons"] and all(len(r) >= 4 for r in ly["polygons"]), P(f"layer {ly['id']}"))
    for gp in ctx["notAcquired"]:
        check(gp["item"] and gp["reason"] and gp["capability"] in m["capabilities"], P(f"data gap {gp.get('item')} documented"))
    has_tourism = any(mt["id"].startswith("tourism.") for mt in ctx["metrics"])
    check((m["capabilities"]["tourism"] != "unavailable") == has_tourism, P("tourism capability matches context"))
    for a_ in load(d / m["files"]["assets"])["assets"]:
        check(a_["sourceId"] in sids, P(f"asset {a_['id']} source declared"))
        break

    # transport: mapped infrastructure only, linked to real road nodes / rail nodes, licence-declared source
    check("transport" in m["files"] and m["capabilities"].get("transport") in ("available", "unavailable"), P("transport file + capability declared"))
    tr = load(d / m["files"]["transport"])
    check(tr["sourceId"] in sids, P("transport source declared"))
    seen_ids = set()
    rn = len(tr["rail"]["nodes"])
    for n_ in tr["nodes"]:
        check(n_["id"] not in seen_ids and n_["mode"] in ("rail", "water", "air", "bus"), P(f"transport node {n_['id']} unique/mode"))
        seen_ids.add(n_["id"])
        check(n_["kind"] in ("rail_station", "rail_halt", "ferry_terminal", "harbour", "marina", "aerodrome", "heliport", "helipad", "bus_station"), P(f"transport kind {n_['kind']}"))
        check(all(0 <= a_["i"] < N and a_["metres"] <= 150 for a_ in n_["access"]), P(f"transport {n_['id']} road links valid"))
        check(not (set(n_) & {"schedule", "timetable", "capacity", "opening_hours", "frequency", "operational"}), P(f"transport {n_['id']} carries no service data"))
        if "rail" in n_:
            check(n_["mode"] == "rail" and 0 <= n_["rail"]["i"] < rn and n_["rail"]["metres"] <= 150, P(f"transport {n_['id']} rail link valid"))
    check(all(0 <= e_[0] < rn and 0 <= e_[1] < rn and e_[0] != e_[1] and e_[2] > 0 for e_ in tr["rail"]["edges"]), P("rail edges valid"))
    check(all(0 <= b_ < rn for b_ in tr["rail"]["boundary"]), P("rail boundary valid"))
    check((m["capabilities"]["transport"] == "available") == bool(tr["nodes"] or tr["rail"]["edges"]), P("transport capability matches content"))

    q = load(d / m["files"]["quality"])
    check(all(k in q for k in ("roads", "assets", "population", "notes")), P("quality sections"))
    check(q["roads"]["nodes"] == N and q["roads"]["directedEdges"] == E, P("quality counts match roads"))

if fails:
    print("\n".join(fails[:60]))
    print(f"{len(fails)} validation failures")
    sys.exit(1)
print(f"Dataset validation passed for {len(catalog['territories'])} territories")
