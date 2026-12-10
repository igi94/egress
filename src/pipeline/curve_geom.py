"""Custom-shape hazard geometry shared by the pipeline and probe.py: same flattening as web/app.js curveXY."""
import math

from shapely.geometry import Polygon


def curve_polygon(curve, lat0):
    """Closed cubic Bézier path (anchors with symmetric smooth handle h in app metres, null = corner) -> polygon in app metres."""
    c0 = math.cos(math.radians(lat0))
    A = [(a["p"][1] * 111320 * c0, -a["p"][0] * 110540) for a in curve["anchors"]]
    H = [tuple(a["h"]) if a.get("h") else (0.0, 0.0) for a in curve["anchors"]]
    n, P = len(A), []
    for i in range(n):
        j = (i + 1) % n
        b1 = (A[i][0] + H[i][0], A[i][1] + H[i][1])
        b2 = (A[j][0] - H[j][0], A[j][1] - H[j][1])
        steps = max(6, min(48, math.ceil(math.hypot(A[j][0] - A[i][0], A[j][1] - A[i][1]) / 10)))
        for k in range(steps):
            t = k / steps
            u = 1 - t
            P.append((u**3 * A[i][0] + 3 * u * u * t * b1[0] + 3 * u * t * t * b2[0] + t**3 * A[j][0],
                      u**3 * A[i][1] + 3 * u * u * t * b1[1] + 3 * u * t * t * b2[1] + t**3 * A[j][1]))
    return Polygon(P).buffer(0)
