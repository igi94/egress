"""Render static scenario maps from the distributed OSM road graph. Requires Pillow."""
import json
import math
from pathlib import Path

from PIL import Image, ImageDraw

DATA = Path(__file__).resolve().parents[2] / "web/data"
OUT = DATA.parent / "previews"
SIZE = (800, 450)
MAJOR = {"motorway", "trunk", "primary", "secondary", "tertiary"}


def read(path):
    return json.loads(path.read_text())


def curve_points(anchors, project):
    points = []
    for i, anchor in enumerate(anchors):
        following = anchors[(i + 1) % len(anchors)]
        a, b = project(*anchor["p"]), project(*following["p"])
        ah, bh = anchor["h"] or (0, 0), following["h"] or (0, 0)
        steps = max(6, min(48, math.ceil(math.dist(a, b) / 10)))
        for k in range(steps):
            t = k / steps
            u = 1 - t
            points.append(tuple(
                u**3 * a[d] + 3*u*u*t*(a[d] + ah[d]) +
                3*u*t*t*(b[d] - bh[d]) + t**3*b[d] for d in range(2)
            ))
    return points


def generate(entry):
    manifest_path = DATA / entry["manifest"]
    manifest = read(manifest_path)
    roads = read(manifest_path.parent / manifest["files"]["roads"])
    scenarios = read(manifest_path.parent / manifest["files"]["scenarios"])
    longitude_scale = 111320 * math.cos(math.radians(manifest["projectionOrigin"][0]))

    def project(lat, lon):
        return lon * longitude_scale, -lat * 110540

    south, west, north, east = manifest["analysisBounds"]
    x0, y0 = project(north, west)
    x1, y1 = project(south, east)
    w, h = SIZE
    scale = min(w / (x1 - x0), h / (y1 - y0)) * 0.94

    def pixel(point):
        x, y = point
        return w / 2 + (x - (x0 + x1) / 2) * scale, h / 2 + (y - (y0 + y1) / 2) * scale

    points = [project(lat, lon) for _, lat, lon, *_ in roads["nodes"]]
    pixels = [pixel(p) for p in points]
    base = Image.new("RGB", SIZE, "#172930")
    draw = ImageDraw.Draw(base)
    for x in range(0, w, 44):
        draw.line((x, 0, x, h), fill="#1e3239")
    for y in range(0, h, 44):
        draw.line((0, y, w, y), fill="#1e3239")
    edges = roads["edges"]
    for major in (False, True):
        for u, v, _, _, highway, _ in edges:
            if (roads["highways"][highway] in MAJOR) == major:
                draw.line((pixels[u], pixels[v]), fill="#a5bcbc" if major else "#4b6870", width=2 if major else 1)

    for scenario in scenarios:
        picture = base.convert("RGBA")
        paint = ImageDraw.Draw(picture, "RGBA")
        for hazard in scenario["hazards"]:
            at = project(*hazard["at"])
            nearest = min(range(len(points)), key=lambda i: math.dist(at, points[i]))
            color = (255, 139, 43) if hazard["kind"] == "fire" else (255, 92, 113)
            if hazard["kind"] in {"road", "roadname"}:
                if hazard["kind"] == "road":
                    indices = hazard["ks"]
                else:
                    indices = [
                        i for i, (u, _, _, _, _, name) in enumerate(edges)
                        if roads["names"][name] == hazard["name"]
                        and math.dist(points[u], points[nearest]) < (hazard.get("r") or 3000)
                    ]
                for i in indices:
                    u, v, *_ = edges[i]
                    paint.line((pixels[u], pixels[v]), fill=color, width=5)
                continue
            overlay = Image.new("RGBA", SIZE)
            layer = ImageDraw.Draw(overlay)
            if hazard.get("curve"):
                outline = [pixel(p) for p in curve_points(hazard["curve"]["anchors"], project)]
                layer.polygon(outline, fill=(*color, 110))
                layer.line(outline + outline[:1], fill=color, width=3)
            else:
                x, y = pixels[nearest]
                r = (hazard.get("r") or 450) * scale
                layer.ellipse((x-r, y-r, x+r, y+r), outline=color, fill=(*color, 80), width=3)
            picture = Image.alpha_composite(picture, overlay)
            paint = ImageDraw.Draw(picture, "RGBA")
        picture.convert("RGB").save(OUT / f'{entry["id"]}-{scenario["id"]}.webp', quality=82, method=6)

    centre_x, centre_y = (x0 + x1) / 2, (y0 + y1) / 2
    bounds = [
        -(centre_y + h / (2 * scale)) / 110540,
        (centre_x - w / (2 * scale)) / longitude_scale,
        -(centre_y - h / (2 * scale)) / 110540,
        (centre_x + w / (2 * scale)) / longitude_scale,
    ]
    return {
        "territory": entry["id"], "datasetVersion": manifest["datasetVersion"],
        "bounds": [round(value, 6) for value in bounds], "generatedFrom": manifest["checksums"][manifest["files"]["roads"]],
        "scenarios": [scenario["id"] for scenario in scenarios],
        "scenarioSourceIds": {scenario["id"]: scenario.get("sourceIds", []) for scenario in scenarios},
    }


def main():
    OUT.mkdir(exist_ok=True)
    metadata = {
        "generator": "python3 src/pipeline/build_previews.py",
        "date": "2026-12-06", "attribution": "© OpenStreetMap contributors",
        "license": "ODbL 1.0", "licenseUrl": "https://www.openstreetmap.org/copyright",
        "layers": ["OSM routing roads", "modeled scenario geometry"],
        "territories": [generate(entry) for entry in read(DATA / "catalog.json")["territories"]],
    }
    (OUT / "sources.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
