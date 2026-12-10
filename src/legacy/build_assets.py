"""Build the ODbL asset snapshot from an OpenStreetMap API map response."""
import collections
import json
import sys
import xml.etree.ElementTree as ET

from build_graph import hav

CATEGORIES = {
    "amenity": {
        "pharmacy": "pharmacy", "hospital": "hospital", "clinic": "clinic",
        "school": "school", "fuel": "fuel", "fire_station": "responder",
        "police": "responder", "ambulance_station": "responder",
    },
    "shop": {"supermarket": "supermarket"},
    "tourism": {"hotel": "hotel", "motel": "hotel"},
}


def tags(element):
    return {tag.get("k"): tag.get("v") for tag in element.findall("tag")}


def category(attrs):
    for key, values in CATEGORIES.items():
        if attrs.get(key) in values:
            return values[attrs[key]]
    if attrs.get("highway") and attrs.get("bridge", "no") != "no":
        return "bridge"
    if attrs.get("building", "no") != "no":
        return "building"
    return None


def build(xml, graph):
    root = ET.parse(xml).getroot()
    nodes = {
        int(node.get("id")): (float(node.get("lat")), float(node.get("lon")), tags(node))
        for node in root.findall("node")
    }
    linked = {int(node[0]): i for i, node in enumerate(graph["nodes"])}
    grid = collections.defaultdict(list)
    for i, (_, lat, lon) in enumerate(graph["nodes"]):
        grid[int(lat * 500), int(lon * 500)].append((i, (lat, lon)))

    def access(points):
        direct = [(0, linked[node], "mapped road node") for node in points if node in linked]
        if direct:
            return sorted(direct)[:2]
        nearest = {}
        for node in points:
            lat, lon, _ = nodes[node]
            y, x = int(lat * 500), int(lon * 500)
            candidates = [
                (hav((lat, lon), coord), i)
                for dy in (-1, 0, 1)
                for dx in (-1, 0, 1)
                for i, coord in grid[y + dy, x + dx]
            ]
            if candidates:
                distance, i = min(candidates)
                if distance <= 100:
                    nearest[i] = min(distance, nearest.get(i, distance))
        return [(round(distance), i, "nearest road node") for i, distance in sorted(nearest.items())]

    bounds = root.find("bounds").attrib
    output = {"source": "OpenStreetMap contributors (ODbL)", "bbox": bounds, "assets": []}
    for obj in [*root.findall("node"), *root.findall("way")]:
        attrs = tags(obj)
        kind = category(attrs)
        if not kind:
            continue
        key = int(obj.get("id"))
        refs = [int(ref.get("ref")) for ref in obj.findall("nd")]
        refs = list(dict.fromkeys(ref for ref in refs if ref in nodes))
        if obj.tag == "node":
            refs = [key]
        if not refs:
            continue
        lat = sum(nodes[ref][0] for ref in refs) / len(refs)
        lon = sum(nodes[ref][1] for ref in refs) / len(refs)
        if not (float(bounds["minlat"]) <= lat <= float(bounds["maxlat"])
                and float(bounds["minlon"]) <= lon <= float(bounds["maxlon"])):
            continue
        entrances = [ref for ref in refs if nodes[ref][2].get("entrance") in {"main", "yes"}]
        if kind == "bridge":
            points = [refs[0], refs[-1]]
            accesses = access(points)
        elif entrances or obj.tag == "node":
            accesses = access(entrances or refs)
        else:
            y, x = int(lat * 500), int(lon * 500)
            candidates = [(hav((lat, lon), coord), i) for dy in (-1, 0, 1)
                          for dx in (-1, 0, 1) for i, coord in grid[y + dy, x + dx]]
            distance, i = min(candidates, default=(float("inf"), None))
            accesses = [(round(distance), i, "nearest node to footprint centre")] if distance <= 100 else []
        output["assets"].append({
            "id": f"{obj.tag}/{key}", "kind": kind, "name": attrs.get("name", ""),
            "lat": round(lat, 6), "lon": round(lon, 6),
            "building": attrs.get("building", "no") != "no",
            "access": [{"i": i, "metres": distance, "method": method} for distance, i, method in accesses],
        })
    return output


if __name__ == "__main__":
    with open(sys.argv[2]) as source:
        graph = json.load(source)
    result = build(sys.argv[1], graph)
    with open(sys.argv[3], "w") as target:
        json.dump(result, target, ensure_ascii=False, separators=(",", ":"))
        target.write("\n")
    print(collections.Counter(asset["kind"] for asset in result["assets"]))
