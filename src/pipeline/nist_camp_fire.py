"""Derive Camp Fire scenario hazard circles from NIST TN 2135 Appendix F (observed fire locations by time).

Rows are georeferenced, timed observations; this script keeps fire observations (types V, S, R, C; not ember-only 'O')
inside a time window and the territory's analysis bounds, de-duplicates them and clusters them into circles.
It is NOT a fire perimeter and it does not interpolate spread. Usage: nist_camp_fire.py <xlsx> HH:MM HH:MM
"""
import json
import math
import sys
from collections import Counter

import openpyxl

from geo import hav


def observations(xlsx, t0, t1, bounds):
    wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
    seen, rows = set(), []
    for ws in wb.worksheets:
        for r in ws.iter_rows(min_row=2, values_only=True):
            src, date, time, tsrc, win, lat, lon, lsrc, isrc, obs, typ = r[:11]
            if not (time and lat and lon and typ in ("V", "S", "R", "C")):
                continue
            if not (t0 <= time.strftime("%H:%M") <= t1):
                continue
            if not (bounds[0] <= lat <= bounds[2] and bounds[1] <= lon <= bounds[3]):
                continue
            key = (round(lat, 5), round(lon, 5), time.strftime("%H:%M"))
            if key in seen:
                continue
            seen.add(key)
            rows.append({"t": time.strftime("%H:%M"), "lat": lat, "lon": lon, "type": typ, "locSource": lsrc})
    return rows


def cluster(rows, radius_m=450, max_clusters=6):
    """Greedy leader clustering: densest points first, each cluster centre is the mean of its members."""
    left = list(rows)
    out = []
    while left and len(out) < max_clusters:
        best = max(left, key=lambda p: sum(hav((p["lat"], p["lon"]), (q["lat"], q["lon"])) <= radius_m for q in left))
        members = [q for q in left if hav((best["lat"], best["lon"]), (q["lat"], q["lon"])) <= radius_m]
        la = sum(m["lat"] for m in members) / len(members)
        lo = sum(m["lon"] for m in members) / len(members)
        r = max(300, min(600, max(hav((la, lo), (m["lat"], m["lon"])) for m in members) + 150))
        out.append({"at": [round(la, 5), round(lo, 5)], "r": int(round(r, -1)), "observations": len(members)})
        left = [q for q in left if q not in members]
    return out, len(left)


if __name__ == "__main__":
    import datetime
    rows = observations(sys.argv[1], sys.argv[2], sys.argv[3], [39.70, -121.70, 39.84, -121.54])
    cl, rest = cluster(rows)
    print(json.dumps({"observations": len(rows), "types": Counter(r["type"] for r in rows), "clusters": cl, "unclustered": rest}, default=dict, indent=1))
