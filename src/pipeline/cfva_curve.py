"""Fit a few-anchor closed Bézier curve (Pen-tool style) to an official CFVA perimeter and report the error.

Usage: cfva_curve.py <shp> <COD_INCEND> <lat0> [max_error_ha] [n_min] [n_max]
Anchors sit on the perimeter, handles are smooth (symmetric) with the app's Catmull-Rom default, then a local search moves
anchors along the perimeter and scales handles to minimise the symmetric difference with the official polygon.
The flattening is the same as web/app.js curveXY (cubic Bézier, step ~10 m, app projection x=lon*111320*cos(lat0), y=-lat*110540).
Prints the hazard JSON on stdout and the error table on stderr.
"""
import json
import math
import random
import sys

import shapefile
from pyproj import Transformer
from shapely.geometry import Polygon, shape
from shapely.ops import transform

shp, code, lat0 = sys.argv[1], sys.argv[2], float(sys.argv[3])
MAX_ERR = float(sys.argv[4]) if len(sys.argv) > 4 else 4.0
N_MIN = int(sys.argv[5]) if len(sys.argv) > 5 else 5
N_MAX = int(sys.argv[6]) if len(sys.argv) > 6 else 14
C0 = math.cos(math.radians(lat0))
rd = shapefile.Reader(shp)
rec = next(sr for sr in rd.shapeRecords() if sr.record["COD_INCEND"] == code)
to_wgs = Transformer.from_crs(7791, 4326, always_xy=True)
g_ll = transform(to_wgs.transform, shape(rec.shape.__geo_interface__))
xy = lambda lat, lon: (lon * 111320 * C0, -lat * 110540)
inv = lambda x, y: (-y / 110540, x / (111320 * C0))
G = Polygon([xy(la, lo) for lo, la in g_ll.exterior.coords]).buffer(0)
ring = list(G.exterior.coords)[:-1]
L = [0.0]
for i in range(len(ring)):
    a, b = ring[i], ring[(i + 1) % len(ring)]
    L.append(L[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
PER = L[-1]


def at(s):  # point on the perimeter at arc length s
    s %= PER
    lo, hi = 0, len(ring)
    while hi - lo > 1:
        m = (lo + hi) // 2
        if L[m] <= s:
            lo = m
        else:
            hi = m
    a, b = ring[lo], ring[(lo + 1) % len(ring)]
    t = (s - L[lo]) / ((L[lo + 1] - L[lo]) or 1)
    return (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))


def flatten(A, H):
    n, P = len(A), []
    for i in range(n):
        j = (i + 1) % n
        b1 = (A[i][0] + H[i][0], A[i][1] + H[i][1])
        b2 = (A[j][0] - H[j][0], A[j][1] - H[j][1])
        steps = max(6, min(48, math.ceil(math.hypot(A[j][0] - A[i][0], A[j][1] - A[i][1]) / 10)))
        for k in range(steps):
            t = k / steps; u = 1 - t
            P.append((u**3 * A[i][0] + 3 * u * u * t * b1[0] + 3 * u * t * t * b2[0] + t**3 * A[j][0],
                      u**3 * A[i][1] + 3 * u * u * t * b1[1] + 3 * u * t * t * b2[1] + t**3 * A[j][1]))
    return P


def handles(A, scale):
    n = len(A)
    return [((A[(i + 1) % n][0] - A[i - 1][0]) / 6 * scale[i], (A[(i + 1) % n][1] - A[i - 1][1]) / 6 * scale[i]) for i in range(n)]


def err(S, sc):
    A = [at(s) for s in S]
    P = Polygon(flatten(A, handles(A, sc))).buffer(0)
    return G.symmetric_difference(P).area / 1e4


random.seed(7)
best_all = None
for n in range(N_MIN, N_MAX + 1):
    random.seed(n)
    S = [PER * i / n for i in range(n)]
    sc = [1.0] * n
    e = err(S, sc)
    step = PER / n / 4
    for it in range(2500):
        S2, sc2 = list(S), list(sc)
        i = random.randrange(n)
        if random.random() < 0.6:
            S2[i] += random.uniform(-step, step)
        else:
            sc2[i] = max(0.2, min(2.5, sc2[i] + random.uniform(-0.3, 0.3)))
        if sorted(S2) != S2 and len(set(round(x) for x in S2)) == n:
            pass
        e2 = err(S2, sc2)
        if e2 < e:
            S, sc, e = S2, sc2, e2
        if it % 800 == 799:
            step *= 0.6
    print(f"n={n:2d} symmetric difference {e:5.2f} ha ({e / (G.area / 1e4):.1%} of {G.area / 1e4:.1f} ha)", file=sys.stderr)
    if best_all is None and e <= MAX_ERR:
        best_all = (n, S, sc, e)
        break
if best_all is None:
    sys.exit("no fit within the requested error")
n, S, sc, e = best_all
A = [at(s) for s in S]
H = handles(A, sc)
anchors = [{"p": [round(inv(*a)[0], 5), round(inv(*a)[1], 5)], "h": [round(h[0], 1), round(h[1], 1)]} for a, h in zip(A, H)]
print(f"chosen n={n}, error {e:.2f} ha", file=sys.stderr)
rp = Polygon(A).representative_point()
print(json.dumps({"kind": "fire", "at": [round(inv(rp.x, rp.y)[0], 5), round(inv(rp.x, rp.y)[1], 5)], "curve": {"anchors": anchors}}, separators=(",", ":")))
