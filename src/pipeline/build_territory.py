"""Build a complete territory package under web/data/territories/<id>/.

Usage: build_territory.py <territory> [--extract data/work/<id>.extract.json]
Reads local raw inputs under data/raw (never committed) and writes the redistributable package.
"""
import argparse
import datetime
import hashlib
import json
import sys
from pathlib import Path

import osmium

import build_assets
import build_context
import build_population
import build_roads
from geo import hav

HERE = Path(__file__).parent
ROOT = HERE.parent.parent
OUT = ROOT / "web" / "data" / "territories"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def dump(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")


def osm_timestamp(pbf):
    try:
        with osmium.io.Reader(str(pbf)) as r:
            return r.header().get("osmosis_replication_timestamp") or None
    except Exception:
        return None


def write_catalog():
    order = ["paradise", "villasimius", "monterosso"]
    rows = []
    for tid in order:
        m = OUT / tid / "manifest.json"
        if m.exists():
            mf = json.loads(m.read_text())
            rows.append({"id": tid, "label": mf["label"], "region": mf["region"], "country": mf["country"],
                         "manifest": f"territories/{tid}/manifest.json"})
    dump(OUT.parent / "catalog.json", {"schemaVersion": 1, "default": "paradise", "territories": rows})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("territory")
    ap.add_argument("--extract")
    args = ap.parse_args()
    tid = args.territory
    cfg = json.loads((HERE / "territories.json").read_text())["territories"][tid]
    pbf = ROOT / "data/raw/osm" / cfg["osmFile"]
    extract = json.loads(Path(args.extract or ROOT / f"data/work/{tid}.extract.json").read_text())
    out = OUT / tid
    today = datetime.date.today().isoformat()

    graph, rstats, comp, main_comp = build_roads.build(extract, cfg)
    assets, astats = build_assets.build(extract, graph, comp, main_comp, cfg)
    pop_cfg = cfg["population"]
    if pop_cfg["provider"] == "tigerweb2020":
        fc = build_population.fetch_tiger(cfg["analysisBounds"], ROOT / "data/raw/census/tiger2020_blocks_paradise.json")
        pop_source, ref_year, vintage = "census2020", 2020, "Census 2020 blocks (TIGERweb)"
        pop_label = "US Census 2020 blocks"
    else:
        fc = build_population.load_istat(ROOT / "data/raw/istat" / pop_cfg["shapefile"], pop_cfg["proCom"])
        pop_source, ref_year, vintage = "istat2021", 2021, "ISTAT census sections 2021"
        pop_label = "ISTAT 2021 census sections"
    zones, pstats = build_population.build(fc, graph, cfg["analysisBounds"], pop_source, ref_year, vintage)

    scen_src = HERE / "scenarios" / f"{tid}.json"
    scenarios = json.loads(scen_src.read_text()) if scen_src.exists() else []
    ctx, extra_assets, extra_sources, cap_extra, cstats = build_context.build(tid, cfg, assets, zones, scenarios)
    if extra_assets:
        astats["supplementary"] = build_assets.link_supplementary(extra_assets, graph, comp, main_comp)
        assets = sorted(assets + extra_assets, key=lambda a_: a_["id"])
        astats["total"] = len(assets)
        astats["linked"] = sum(1 for a_ in assets if a_["access"])
        for a_ in extra_assets:
            astats["kind:" + a_["kind"]] = astats.get("kind:" + a_["kind"], 0) + 1
    astats["context"] = cstats

    # asset -> population zone by point in polygon (zones are whole; an asset outside every zone gets zone = None)
    from shapely.geometry import Point, Polygon
    from shapely.strtree import STRtree
    zpolys = [Polygon(poly[0], poly[1:]).buffer(0) for z in zones for poly in z["polygons"]]
    zowner = [z["id"] for z in zones for _ in z["polygons"]]
    ztree = STRtree(zpolys) if zpolys else None
    for a_ in assets:
        a_["zone"] = None
        if ztree is not None:
            pt = Point(a_["lon"], a_["lat"])
            for j in ztree.query(pt):
                if zpolys[int(j)].covers(pt):
                    a_["zone"] = zowner[int(j)]
                    break
    astats["withZone"] = sum(1 for a_ in assets if a_["zone"])

    graph.update({"source": "OpenStreetMap contributors (ODbL 1.0)", "bbox": cfg["roadBounds"]})
    dump(out / "roads.json", graph)
    dump(out / "assets.json", {"source": "OpenStreetMap contributors (ODbL 1.0)" + (" + supplementary sources per asset sourceId" if extra_assets else ""), "bbox": cfg["analysisBounds"], "assets": assets})
    dump(out / "population.json", zones)

    ts = osm_timestamp(pbf) or "unknown"
    sources = json.loads((HERE / "sources.json").read_text())
    used = list(dict.fromkeys(["osm", pop_source] + sources["byTerritory"].get(tid, []) + extra_sources))
    src_rows = []
    for s in used:
        row = dict(sources["sources"][s])
        if s == "osm":
            row.update({"retrievedAt": today, "referencePeriod": f"extract timestamp {ts}",
                        "downloadUrl": f"https://download.geofabrik.de/{cfg['osmExtract']}-latest.osm.pbf",
                        "sha256": sha256(pbf), "extent": f"roadBounds {cfg['roadBounds']}, analysisBounds {cfg['analysisBounds']}"})
        src_rows.append(row)
    dump(out / "sources.json", src_rows)

    dump(out / "scenarios.json", scenarios)
    dump(out / "context.json", ctx)

    quality = {
        "generatedAt": today, "roads": rstats, "assets": astats, "population": pstats,
        "checks": [], "notes": [
            "Counts describe this snapshot only; OpenStreetMap is not complete and a missing record does not mean a missing service.",
            "Exits are boundary crossings of the routed area on roads with at least 300 m of continuation, in the main strongly connected component.",
            "Population is the sum of whole zones intersecting the analysis area; it is not a count of isolated people.",
        ]}
    dump(out / "quality.json", quality)

    files = {k: f"{k}.json" for k in ("roads", "assets", "population", "scenarios", "sources", "context", "quality")}
    checksums = {v: sha256(out / v) for v in files.values()}
    version = today + "-" + hashlib.sha256("".join(checksums[f] for f in sorted(checksums) if f != "quality.json").encode()).hexdigest()[:8]
    population_area = ("Whole Census blocks intersecting the Paradise analysis bounds" if tid == "paradise"
                       else "Whole census sections of the municipality")
    population_coverage = f"{population_area}. {sum(bool(z['junctions']) for z in zones)} of {len(zones)} zones have modeled road nodes."
    manifest = {
        "schemaVersion": 1, "territoryId": tid, "datasetVersion": version, "label": cfg["label"], "region": cfg["region"],
        "country": cfg["country"], "defaultLocale": cfg["locale"], "timezone": cfg["timezone"], "center": cfg["center"],
        "roadBounds": cfg["roadBounds"], "analysisBounds": cfg["analysisBounds"],
        "defaultView": {"center": cfg["center"]}, "projectionOrigin": cfg["center"],
        "files": files, "checksums": checksums,
        "capabilities": {
            "roadRouting": "available",
            "assets": "partial" if astats["total"] else "unavailable",
            "population": "available" if zones else "unavailable",
            "evacuationZones": "unavailable", "historicalHazards": cfg.get("capabilityOverrides", {}).get("historicalHazards", "unavailable"), "tourism": cap_extra.get("tourism", "unavailable"),
            "responders": "available" if astats.get("kind:responder") else "unavailable",
        },
        "populationReferenceYear": ref_year, "populationLabel": pop_label, "defaultScenarioId": scenarios[0]["id"] if scenarios else None,
        "coverage": f"Routed network {cfg['roadBounds']}. Asset search bounds {cfg['analysisBounds']}. Population: {population_coverage}",
        "populationCoverage": population_coverage,
    }
    dump(out / "manifest.json", manifest)
    write_catalog()
    print(json.dumps({"roads": rstats, "assets": astats, "population": pstats}, indent=1))
    for f in files.values():
        print(f, (out / f).stat().st_size)


if __name__ == "__main__":
    main()
