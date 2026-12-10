#!/usr/bin/env python3
"""Field-by-field audit: which parts of each shipped JSON file are reproduced EXACTLY by the
persistent databases, and which are not stored in them at all.
Reads web/data/territories/<id>/*.json and databases/<id>.rl (read-only, never modified).
Run from the repository root: python scripts/audit_json_coverage.py [--out reports/json_coverage.json]
"""
import argparse, gzip, json, math
from pathlib import Path
import relate

ROOT = Path(__file__).resolve().parents[1]
TERRITORIES = ["paradise", "villasimius", "monterosso"]


def rows(db, q, p=None):
    return [dict(r) for r in db.execute(q, p)]


def close(a, b):
    return a == b or (isinstance(a, (int, float)) and isinstance(b, (int, float)) and math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-9))


def size(path):
    raw = path.read_bytes()
    return len(raw), len(gzip.compress(raw, 6))


def audit(territory):
    d = ROOT / "web/data/territories" / territory
    man = json.loads((d / "manifest.json").read_text())
    j = {k: json.loads((d / v).read_text()) for k, v in man["files"].items()}
    out = {"territory": territory, "files": {}}
    with relate.connect(str(ROOT / "databases" / f"{territory}.rl"), read_only=True) as db:
        # ---- roads
        roads = j["roads"]
        n = {r["i"]: r for r in rows(db, "MATCH (n:Junction) RETURN n.i AS i, n.id AS id, n.lat AS lat, n.lon AS lon")}
        nodes_ok = len(n) == len(roads["nodes"]) and all(n[i]["id"] == x[0] and close(n[i]["lat"], x[1]) and close(n[i]["lon"], x[2]) for i, x in enumerate(roads["nodes"]))
        e = {r["k"]: r for r in rows(db, "MATCH (a:Junction)-[r:ROAD]->(b:Junction) RETURN r.k AS k, a.i AS u, b.i AS v, r.length AS length, r.time AS time, r.highway AS hw, r.name AS name, r.way_id AS way, r.stable_id AS sid")}
        edges_ok = len(e) == len(roads["edges"])
        speed_ok = True
        for k, x in enumerate(roads["edges"]):
            r = e[k]
            edges_ok &= r["u"] == x[0] and r["v"] == x[1] and close(r["length"], x[2]) and r["hw"] == roads["highways"][x[4]] and r["name"] == (roads["names"][x[5]] or "") and r["way"] == roads["edgeWayIds"][k]
            speed_ok &= close(r["time"], x[2] / x[3])  # speed itself is stored only as time = length / speed
        ex = sorted((r["i"], r["side"], r["name"]) for r in rows(db, "MATCH (x:Exit)-[:AT]->(j:Junction) RETURN j.i AS i, x.side AS side, x.name AS name"))
        exj = sorted((x[0], x[1], x[2] or "Unnamed road") for x in roads["exits"])
        out["files"]["roads.json"] = {"junctions_and_geometry_exact": nodes_ok, "edges_length_class_name_way_exact": edges_ok,
            "travel_time_equals_length_over_speed": speed_ok, "exits_exact": ex == exj,
            "not_in_db": ["raw speed km/h per edge (kept only as time)", "source/bbox header"], "db_rebuildable": nodes_ok and edges_ok and ex == exj}
        # ---- assets
        A = {r["id"]: r for r in rows(db, "MATCH (a:Asset) RETURN a.id AS id, a.kind AS kind, a.name AS name, a.lat AS lat, a.lon AS lon, a.building AS building, a.source_id AS sid, a.zone_id AS zone")}
        assets = j["assets"]["assets"]
        a_ok = len(A) == len(assets) and all(close(A[a["id"]]["lat"], a["lat"]) and close(A[a["id"]]["lon"], a["lon"]) and A[a["id"]]["kind"] == a["kind"] and A[a["id"]]["name"] == a["name"]
                                              and A[a["id"]]["building"] == a["building"] and A[a["id"]]["sid"] == a["sourceId"] and A[a["id"]]["zone"] == a.get("zone") for a in assets)
        links = sorted((r["id"], r["i"], r["method"], r["metres"], r["confidence"]) for r in rows(db, "MATCH (a:Asset)-[r:ACCESSES]->(j:Junction) RETURN a.id AS id, j.i AS i, r.method AS method, r.metres AS metres, r.confidence AS confidence"))
        lj = sorted((a["id"], x["i"], x["method"], x["metres"], x["confidence"]) for a in assets for x in a["access"])
        extra = sorted({k for a in assets for k in a} - {"id", "kind", "name", "lat", "lon", "building", "sourceId", "access", "zone"})
        out["files"]["assets.json"] = {"assets_exact": a_ok, "access_links_exact": links == lj, "keys_not_in_db": extra, "db_rebuildable": a_ok and links == lj and not extra}
        # ---- population
        pop = j["population"]
        C = {r["id"]: r for r in rows(db, "MATCH (z:CensusBlock) RETURN z.id AS id, z.population AS p, z.reference_year AS y, z.source_id AS s")}
        c_ok = len(C) == len(pop) and all(C[z["id"]]["p"] == z["population"] and C[z["id"]]["y"] == z["referenceYear"] and C[z["id"]]["s"] == z["sourceId"] for z in pop)
        cl = sorted((r["z"], r["i"]) for r in rows(db, "MATCH (z:CensusBlock)-[:CONTAINS]->(j:Junction) RETURN z.id AS z, j.i AS i"))
        cj = sorted((z["id"], i) for z in pop for i in z["junctions"])
        poly_bytes = sum(len(json.dumps(z["polygons"], separators=(",", ":"))) for z in pop)
        out["files"]["population.json"] = {"values_and_junction_links_exact": c_ok and cl == cj, "polygons_in_db": False, "polygon_bytes_not_in_db": poly_bytes,
            "not_in_db": ["polygons (drawn on the map)", "geometryVintage"], "db_rebuildable": False}
        # ---- sources
        S = {r["id"]: r for r in rows(db, "MATCH (s:Source) RETURN s.id AS id, s.title AS title, s.publisher AS publisher, s.url AS url, s.license AS license, s.license_url AS license_url, s.attribution AS attribution, s.license_evidence AS license_evidence, s.reference_period AS reference_period, s.usage AS usage, s.status AS status, s.redistributable AS redistributable")}
        mapping = {"title": "title", "publisher": "publisher", "url": "url", "license": "license", "licenseUrl": "license_url", "attribution": "attribution", "licenseEvidence": "license_evidence", "referencePeriod": "reference_period", "usage": "usage", "status": "status", "redistributable": "redistributable"}
        src = j["sources"]
        s_ok = len(S) == len(src) and all(all(S[s["id"]][m] == (s.get(k) if k in ("title", "publisher", "url", "license", "usage", "status") else (s.get(k) or "")) or (k == "redistributable" and S[s["id"]][m] == bool(s.get(k))) for k, m in mapping.items()) for s in src)
        lost = sorted({k for s in src for k in s} - set(mapping) - {"id"})
        out["files"]["sources.json"] = {"stored_fields_exact": s_ok, "not_in_db": lost, "db_rebuildable": False}
        # ---- context
        ctx = j["context"]
        M = {r["id"]: r for r in rows(db, "MATCH (m:ContextMetric) RETURN m.id AS id, m.label AS label, m.value AS value, m.unit AS unit, m.period AS period, m.scope AS scope, m.source_id AS sid, m.derivation AS derivation, m.caveat AS caveat")}
        m_ok = len(M) == len(ctx["metrics"]) and all(close(M[m["id"]]["value"], m["value"]) and all(M[m["id"]][k] == m.get(k2 or k) for k, k2 in [("label", None), ("unit", None), ("period", None), ("scope", None), ("derivation", None)]) and M[m["id"]]["sid"] == m["sourceId"] and M[m["id"]]["caveat"] == (m.get("caveat") or "") for m in ctx["metrics"])
        L = {r["id"]: r for r in rows(db, "MATCH (l:ContextLayer) RETURN l.id AS id, l.polygons AS polygons")}
        gaps = sorted((g["item"], g["capability"], g["reason"]) for g in ctx["notAcquired"])
        gdb = sorted((r["item"], r["capability"], r["reason"]) for r in rows(db, "MATCH (g:DataGap) RETURN g.item AS item, g.capability AS capability, g.reason AS reason"))
        layer_bytes = sum(len(json.dumps(l["polygons"], separators=(",", ":"))) for l in ctx["layers"])
        out["files"]["context.json"] = {"metrics_exact": m_ok, "data_gaps_exact": gaps == gdb, "layers_in_db": sorted(L), "layer_geometry_in_db": False, "layer_polygon_bytes_not_in_db": layer_bytes,
            "not_in_db": ["layer polygons and attributes", "schemaVersion header"], "db_rebuildable": False}
        out["files"]["manifest.json"] = {"not_in_db": ["bounds, centre, projection origin, file checksums, capabilities detail (only a subset on the Dataset node)"], "db_rebuildable": False}
        out["files"]["scenarios.json"] = {"not_in_db": ["scenario definitions: hazards geometry, icons, assumptions, sourceIds, aliases (the base DB is the blank state; a scenario adds Hazard nodes at run time)"], "db_rebuildable": False}
        out["files"]["quality.json"] = {"not_in_db": ["entire build-quality report"], "fetched_by_app": False, "db_rebuildable": False}
    for name, entry in out["files"].items():
        raw, gz = size(d / name)
        entry["bytes"], entry["gzip_bytes"] = raw, gz
        entry.setdefault("fetched_by_app", True)
    out["db_bytes"] = (ROOT / "databases" / f"{territory}.rl").stat().st_size
    out["db_gzip_bytes"] = len(gzip.compress((ROOT / "databases" / f"{territory}.rl").read_bytes(), 6))
    out["json_bytes_total"] = sum(v["bytes"] for v in out["files"].values())
    out["json_gzip_total"] = sum(v["gzip_bytes"] for v in out["files"].values())
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    res = [audit(t) for t in TERRITORIES]
    for r in res:
        print(f"\n{r['territory']}: json {r['json_bytes_total']:,} B (gzip {r['json_gzip_total']:,}) vs .rl {r['db_bytes']:,} B (gzip {r['db_gzip_bytes']:,})")
        for name, v in r["files"].items():
            flags = {k: v[k] for k in v if k.endswith("exact") or k.startswith("db_rebuildable") or k == "fetched_by_app"}
            print(f"  {name:16} {v['bytes']:>9,} B  {flags}")
    if args.out:
        args.out.write_text(json.dumps(res, indent=2) + "\n", encoding="utf-8")
