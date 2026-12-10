"""Join TIGERweb Census 2020 block geometry to the modeled road nodes."""
import json
import sys
from pathlib import Path


def inside_ring(x, y, ring):
    inside = False
    a = ring[-1]
    for b in ring:
        if (a[1] > y) != (b[1] > y):
            crossing = a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])
            if x < crossing:
                inside = not inside
        a = b
    return inside


def build(features, graph):
    remaining = list(enumerate(graph["nodes"]))
    blocks = []
    for feature in sorted(features, key=lambda row: row["properties"]["GEOID"]):
        geometry = feature["geometry"]
        polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
        vertices = [point for polygon in polygons for ring in polygon for point in ring]
        west, south = map(min, zip(*vertices))
        east, north = map(max, zip(*vertices))
        junctions, outside = [], []
        for i, node in remaining:
            _, y, x = node
            if west <= x <= east and south <= y <= north and any(
                inside_ring(x, y, polygon[0]) and not any(inside_ring(x, y, hole) for hole in polygon[1:])
                for polygon in polygons
            ):
                junctions.append(i)
            else:
                outside.append((i, node))
        remaining = outside
        props = feature["properties"]
        blocks.append({"id": props["GEOID"], "population": props["POP100"], "polygons": polygons, "junctions": junctions})
    return blocks


if __name__ == "__main__":
    features = json.loads(Path(sys.argv[1]).read_text())["features"]
    graph = json.loads(Path(sys.argv[2]).read_text())
    blocks = build(features, graph)
    Path(sys.argv[3]).write_text(json.dumps(blocks, separators=(",", ":")) + "\n")
