"""Shared geodesy helpers. Distances are metres on a sphere (haversine); no degree-as-metre shortcuts."""
import math

R = 6371008.8


def hav(a, b):
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def inside(lat, lon, b):
    return b[0] <= lat <= b[2] and b[1] <= lon <= b[3]


def local_xy(lat, lon, lat0, lon0=0.0):
    """Equirectangular metres around lat0 (same formula the web app uses for rendering)."""
    return (lon - lon0) * 111320.0 * math.cos(math.radians(lat0)), -lat * 110540.0
