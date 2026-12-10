"""Evaluate scenario hazards on a built package, mirroring web/app.js semantics, for authoring and QA.

Usage: probe.py <territory> [scenario-id ...]   (reads web/data/territories/<id>/scenarios.json)
Hazards: fire/zone circles close nodes and segments within radius (metres, planar projection of the territory);
roadname closes all segments with that exact name whose start node is within r of the snapped point.
"""
import heapq
import json
import math
import sys
from collections import defaultdict, deque
from pathlib import Path

ROOT = Path(__file__).parent.parent.parent


class Pkg:
    def __init__(self, tid):
        d = ROOT / "web/data/territories" / tid
        self.m = json.loads((d / "manifest.json").read_text())
        self.g = json.loads((d / "roads.json").read_text())
        self.assets = json.loads((d / "assets.json").read_text())["assets"]
        self.pop = json.loads((d / "population.json").read_text())
        self.scn = json.loads((d / "scenarios.json").read_text())
        c = math.cos(math.radians(self.m["projectionOrigin"][0]))
        self.xy = [(n[2] * 111320 * c, -n[1] * 110540) for n in self.g["nodes"]]
        self.c = c
        self.E = self.g["edges"]
        self.out, self.inc = defaultdict(list), defaultdict(list)
        for k, e in enumerate(self.E):
            self.out[e[0]].append(k)
            self.inc[e[1]].append(k)
        self.exits = [e[0] for e in self.g["exits"]]

    def to_xy(self, lat, lon):
        return lon * 111320 * self.c, -lat * 110540

    def snap(self, pt):
        x, y = self.to_xy(*pt)
        return min(range(len(self.xy)), key=lambda i: (self.xy[i][0] - x) ** 2 + (self.xy[i][1] - y) ** 2)

    def hazards(self, sc):
        blk, closed = set(), set()
        for h in sc["hazards"]:
            i = self.snap(h["at"])
            if h["kind"] in ("fire", "zone") and h.get("curve"):
                # custom shape (independent implementation with shapely): nodes inside block, segments that touch it close
                from shapely.geometry import LineString, Point
                from curve_geom import curve_polygon
                poly = curve_polygon(h["curve"], self.m["projectionOrigin"][0])
                blk |= {j for j, (a, b) in enumerate(self.xy) if poly.covers(Point(a, b))}
                for k, e in enumerate(self.E):
                    if LineString([self.xy[e[0]], self.xy[e[1]]]).intersects(poly):
                        closed.add(k)
            elif h["kind"] in ("fire", "zone"):
                x, y = self.to_xy(*h["at"])
                r2 = h.get("r", 450) ** 2
                # app centres the circle on the snapped junction
                x, y = self.xy[i]
                blk |= {j for j, (a, b) in enumerate(self.xy) if (a - x) ** 2 + (b - y) ** 2 <= r2}
                for k, e in enumerate(self.E):
                    (ax, ay), (bx, by) = self.xy[e[0]], self.xy[e[1]]
                    dx, dy = bx - ax, by - ay
                    L = dx * dx + dy * dy
                    t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / L)) if L else 0
                    if (ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2 <= r2:
                        closed.add(k)
            elif h["kind"] == "roadname":
                rad = h.get("r", 3000)
                nm = self.g["names"].index(h["name"]) if h["name"] in self.g["names"] else None
                if nm is None:
                    print("  WARNING: no road named", h["name"])
                    continue
                x, y = self.xy[i]
                closed |= {k for k, e in enumerate(self.E) if e[5] == nm and math.hypot(self.xy[e[0]][0] - x, self.xy[e[0]][1] - y) < rad}
        return blk, closed

    def reach_exits(self, blk=(), closed=()):
        seen = set(e for e in self.exits if e not in blk)
        q = deque(seen)
        while q:
            v = q.popleft()
            for k in self.inc[v]:
                u = self.E[k][0]
                if u in seen or u in blk or v in blk or k in closed:
                    continue
                seen.add(u)
                q.append(u)
        return seen

    def route(self, src, blk=(), closed=()):
        if src in blk:
            return None
        dist = {src: 0.0}
        pq = [(0.0, src)]
        while pq:
            d, u = heapq.heappop(pq)
            if d > dist[u]:
                continue
            if u in self.exits and u not in blk:
                return d
            for k in self.out[u]:
                e = self.E[k]
                v = e[1]
                if v in blk or k in closed:
                    continue
                nd = d + e[2] / e[3]
                if nd < dist.get(v, 1e18):
                    dist[v] = nd
                    heapq.heappush(pq, (nd, v))
        return None

    def evaluate(self, sc):
        blk, closed = self.hazards(sc)
        r0 = self.reach_exits()
        r1 = self.reach_exits(blk, closed)
        iso = {i for i in r0 if i not in r1}
        res = {"hazards": len(sc["hazards"]), "blockedNodes": len(blk), "closedSegments": len(closed), "baselineReachable": len(r0), "newlyIsolatedNodes": len(iso)}
        kinds = defaultdict(int)
        n_assets = 0
        for a in self.assets:
            acc = [x["i"] for x in a["access"]]
            if any(i in r0 for i in acc) and not any(i in r1 for i in acc):
                kinds[a["kind"]] += 1
                n_assets += 1
        res["isolatedAssets"] = dict(kinds)
        zones = [z for z in self.pop if any(j in iso for j in z["junctions"])]
        res["zonesWithIsolatedNodes"] = len(zones)
        res["populationInThoseZones"] = sum(z["population"] or 0 for z in zones)
        if sc.get("origin"):
            o = self.snap(sc["origin"])
            res["originSnapped"] = o
            b, s = self.route(o), self.route(o, blk, closed)
            res["originToNearestExitMin"] = {"baseline": None if b is None else round(b / 60, 1), "scenario": None if s is None else round(s / 60, 1)}
        return res


if __name__ == "__main__":
    pkg = Pkg(sys.argv[1])
    want = sys.argv[2:]
    for sc in pkg.scn:
        if want and sc["id"] not in want:
            continue
        print(sc["id"], json.dumps(pkg.evaluate(sc)))
