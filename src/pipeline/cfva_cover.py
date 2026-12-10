"""Turn an official CFVA burned-area perimeter into scenario hazards.

Usage: cfva_cover.py <shp> <COD_INCEND> polygon [tolerance_m]   -> one exact polygon hazard (the app's `ring` primitive)
       cfva_cover.py <shp> <COD_INCEND> [radius_m]               -> legacy: cover with fire circles (overshoots the area)
Greedy cover of a 40 m grid of interior points with circles of the given radius until >= 98 % are covered.
Prints circles (lat, lon, r) and the area overshoot, so the scenario assumptions can state it. The perimeter is the
FINAL burned area; the circles carry no timing.
"""
import math
import sys

import shapefile
from pyproj import Transformer
from shapely.geometry import Point, shape
from shapely.ops import transform

shp, code = sys.argv[1], sys.argv[2]
MODE_POLYGON = len(sys.argv) > 3 and sys.argv[3] == "polygon"
R = 300.0 if MODE_POLYGON or len(sys.argv) <= 3 else float(sys.argv[3])
rd = shapefile.Reader(shp)
rec = next(sr for sr in rd.shapeRecords() if sr.record["COD_INCEND"] == code)
g = shape(rec.shape.__geo_interface__)  # metres, EPSG:7791 (RDN2008 / UTM 32N)
if MODE_POLYGON:
    import json
    tol = float(sys.argv[4]) if len(sys.argv) > 4 else 12.0
    t = Transformer.from_crs(7791, 4326, always_xy=True)
    gs = g.simplify(tol)
    ring = [[round(la, 5), round(lo, 5)] for lo, la in (t.transform(x, y) for x, y in gs.exterior.coords)][:-1]
    rp = gs.representative_point()
    lo, la = t.transform(rp.x, rp.y)
    print(f"polygon {g.area / 1e4:.2f} ha -> simplified {gs.area / 1e4:.2f} ha ({len(ring)} vertices, tolerance {tol:.0f} m), "
          f"symmetric difference {g.symmetric_difference(gs).area / 1e4:.2f} ha", file=sys.stderr)
    print(json.dumps({"kind": "fire", "at": [round(la, 5), round(lo, 5)], "ring": ring}, separators=(",", ":")))
    sys.exit(0)
pts = []
x0, y0, x1, y1 = g.bounds
step = 40.0
y = y0
while y <= y1:
    x = x0
    while x <= x1:
        if g.contains(Point(x, y)):
            pts.append((x, y))
        x += step
    y += step
left, circles = set(range(len(pts))), []
while len(left) > 0.02 * len(pts):
    best, gain = None, -1
    for i in range(0, len(pts), 3):
        c = pts[i]
        n = sum(1 for j in left if math.hypot(pts[j][0] - c[0], pts[j][1] - c[1]) <= R)
        if n > gain:
            best, gain = c, n
    circles.append(best)
    left -= {j for j in left if math.hypot(pts[j][0] - best[0], pts[j][1] - best[1]) <= R}
union = None
for c in circles:
    d = Point(*c).buffer(R)
    union = d if union is None else union.union(d)
t = Transformer.from_crs(7791, 4326, always_xy=True)
print({k: rec.record[k] for k in ("COD_INCEND", "DATA", "COMUNE", "TOPONIMO", "TOTALE_HA")})
print(f"polygon {g.area / 1e4:.1f} ha, circles {len(circles)} r={R:.0f} m, union {union.area / 1e4:.1f} ha, "
      f"covered {union.intersection(g).area / g.area:.1%} of polygon, outside polygon {union.difference(g).area / 1e4:.1f} ha")
for c in circles:
    lo, la = t.transform(*c)
    print(f'{{"kind": "fire", "at": [{la:.5f}, {lo:.5f}], "r": {R:.0f}}},')
