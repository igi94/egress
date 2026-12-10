"""Render a quick PNG of a built territory (roads by class, assets, exits, bounds) for manual review."""
import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).parent.parent.parent
tid = sys.argv[1]
d = ROOT / "web/data/territories" / tid
g = json.loads((d / "roads.json").read_text())
m = json.loads((d / "manifest.json").read_text())
a = json.loads((d / "assets.json").read_text())["assets"]
s, w, n, e = m["roadBounds"]
k = math.cos(math.radians(m["center"][0]))
S = 1400 / ((e - w) * k)
X = lambda lon: (lon - w) * k * S + 20
Y = lambda lat: (n - lat) * S + 20
img = Image.new("RGB", (int((e - w) * k * S) + 40, int((n - s) * S) + 40), "white")
dr = ImageDraw.Draw(img)
W = {"motorway": 3, "trunk": 3, "primary": 3, "secondary": 2, "tertiary": 2, "unclassified": 1, "residential": 1, "service": 1}
for ed in g["edges"]:
    u, v = g["nodes"][ed[0]], g["nodes"][ed[1]]
    hw = g["highways"][ed[4]].replace("_link", "")
    dr.line([X(u[2]), Y(u[1]), X(v[2]), Y(v[1])], fill=(60, 60, 60) if W.get(hw, 1) > 1 else (150, 150, 150), width=W.get(hw, 1))
for x in a:
    if x["kind"] != "building":
        dr.ellipse([X(x["lon"]) - 3, Y(x["lat"]) - 3, X(x["lon"]) + 3, Y(x["lat"]) + 3], fill=(255, 140, 0))
for ex in g["exits"]:
    nd = g["nodes"][ex[0]]
    dr.polygon([(X(nd[2]), Y(nd[1]) - 9), (X(nd[2]) - 7, Y(nd[1]) + 6), (X(nd[2]) + 7, Y(nd[1]) + 6)], fill="red")
    dr.text((X(nd[2]) + 9, Y(nd[1]) - 6), ex[2][:24], fill="red")
for key, c in (("roadBounds", "blue"), ("analysisBounds", "green")):
    bs, bw, bn, be = m[key]
    dr.rectangle([X(bw), Y(bn), X(be), Y(bs)], outline=c, width=2)
img.save(ROOT / f"data/work/{tid}.png")
