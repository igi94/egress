"""Unit tests for the data pipeline on tiny hand-made fixtures (no geographic dataset needed).

Run from the repository root:  .venv/bin/python -m unittest tests/test_pipeline.py -v
"""
import math
import sys
import unittest
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "src" / "pipeline"))
import build_roads as br  # noqa: E402
from geo import hav, local_xy  # noqa: E402


def way(wid, hw, pts, **tags):
    return {"id": wid, "tags": {"highway": hw, **tags}, "nodes": [[i + 1 + 100 * wid, la, lo] for i, (la, lo) in enumerate(pts)]}


CFG_IT = {"roadBounds": [44.0, 9.0, 44.1, 9.1], "country": "IT", "speedUnit": "kmh"}
CFG_US = {"roadBounds": [39.0, -121.0, 39.1, -120.9], "country": "US", "speedUnit": "mph"}


class Speed(unittest.TestCase):
    def sp(self, tags, hw="residential", country="IT", unit="kmh"):
        return br.parse_speed(tags, hw, country, unit, Counter())[0]

    def test_units(self):
        self.assertAlmostEqual(self.sp({"maxspeed": "50"}), 50 / 3.6, 3)                  # bare number in Italy = km/h
        self.assertAlmostEqual(self.sp({"maxspeed": "30 mph"}), 30 * 0.44704, 3)           # explicit mph always honoured
        self.assertAlmostEqual(self.sp({"maxspeed": "25"}, country="US", unit="mph"), 25 * 0.44704, 3)
        self.assertAlmostEqual(self.sp({"maxspeed": "40 km/h"}, country="US", unit="mph"), 40 / 3.6, 3)
        self.assertAlmostEqual(self.sp({"maxspeed": "IT:urban"}), 50 / 3.6, 3)

    def test_default_and_garbage(self):
        n = Counter()
        v, src = br.parse_speed({"maxspeed": "signals"}, "tertiary", "IT", "kmh", n)
        self.assertEqual(src, "default")
        self.assertEqual(n["unparsedMaxspeed"], 1)
        self.assertAlmostEqual(v, 50 / 3.6, 3)


class Rules(unittest.TestCase):
    def test_oneway(self):
        self.assertEqual(br.oneway({"oneway": "yes"}, "residential"), 1)
        self.assertEqual(br.oneway({"oneway": "-1"}, "residential"), -1)
        self.assertEqual(br.oneway({"junction": "roundabout"}, "residential"), 1)
        self.assertEqual(br.oneway({}, "motorway"), 1)
        self.assertEqual(br.oneway({"oneway": "no"}, "motorway"), 0)

    def test_access(self):
        n = Counter()
        self.assertFalse(br.allowed({"highway": "residential", "access": "private"}, n))
        self.assertTrue(br.allowed({"highway": "residential", "access": "private", "motor_vehicle": "destination"}, n))
        self.assertFalse(br.allowed({"highway": "service", "service": "driveway"}, n))
        self.assertFalse(br.allowed({"highway": "residential", "motor_vehicle": "no"}, n))
        self.assertTrue(br.allowed({"highway": "residential"}, n))


class Graph(unittest.TestCase):
    def build(self, ways, cfg=CFG_IT):
        return br.build({"ways": ways}, cfg)

    def test_oneway_directions_and_reverse(self):
        a, b, c = (44.01, 9.01), (44.01, 9.02), (44.01, 9.03)
        g, st, comp, main = self.build([way(1, "residential", [a, b, c], oneway="-1")])
        edges = {(g["nodes"][u][0], g["nodes"][v][0]) for u, v, *_ in g["edges"]}
        self.assertEqual(edges, {(103, 102), (102, 101)})  # -1: against drawing direction only

    def test_lengths_are_geodesic_metres(self):
        a, b = (44.0, 9.0), (44.001, 9.0)
        g, *_ = self.build([way(1, "residential", [a, b])])
        self.assertAlmostEqual(g["edges"][0][2], hav(a, b), delta=0.1)
        self.assertAlmostEqual(g["edges"][0][2], 111.2, delta=0.5)

    def test_components_kept_not_dropped(self):
        w1 = way(1, "residential", [(44.01, 9.01), (44.01, 9.02)])
        w2 = way(2, "residential", [(44.05, 9.05), (44.05, 9.06)])
        g, st, comp, main = self.build([w1, w2])
        self.assertEqual(st["nodes"], 4)
        self.assertEqual(st["stronglyConnectedComponents"], 2)

    def test_one_way_dead_end_is_not_main_component(self):
        # a→b one-way only: strongly connected components are singletons
        g, st, *_ = self.build([way(1, "residential", [(44.01, 9.01), (44.01, 9.02)], oneway="yes")])
        self.assertEqual(st["stronglyConnectedComponents"], 2)

    def test_exit_requires_continuation_and_public_class(self):
        # tertiary road crossing the north boundary with a long continuation -> exit
        long_way = way(1, "tertiary", [(44.09, 9.05), (44.099, 9.05), (44.11, 9.05)])
        # residential road crossing the boundary -> never an exit (local street)
        local = way(2, "residential", [(44.09, 9.06), (44.099, 9.06), (44.11, 9.06)])
        # tertiary stub that ends 50 m after the boundary -> rejected (no continuation)
        stub = way(3, "tertiary", [(44.09, 9.07), (44.0999, 9.07), (44.1004, 9.07)])
        g, st, *_ = self.build([long_way, local, stub])
        names = [e[4] for e in g["exits"]]
        self.assertEqual(len(g["exits"]), 1)
        self.assertEqual(g["exits"][0][3], 1)
        self.assertEqual(g["exits"][0][1], "N")
        self.assertIn("short-continuation(<300m)", st["exitsRejected"])

    def test_exits_in_main_component_only(self):
        # one-way road leaving the area: its boundary node cannot be reached both ways -> not in main component
        way1 = way(1, "tertiary", [(44.09, 9.05), (44.099, 9.05), (44.11, 9.05)], oneway="yes")
        g, st, *_ = self.build([way1])
        self.assertEqual(len(g["exits"]), 0)

    def test_deterministic(self):
        ws = [way(1, "residential", [(44.01, 9.01), (44.01, 9.02), (44.02, 9.02)]), way(2, "tertiary", [(44.02, 9.02), (44.03, 9.03)])]
        self.assertEqual(self.build(ws)[0], self.build(ws)[0])


class Projection(unittest.TestCase):
    def test_scale_changes_with_latitude(self):
        # 0.01 degrees of longitude is shorter in Liguria than in California: the old fixed-latitude projection was wrong for Italy
        paradise = local_xy(39.76, -121.60, 39.76)[0] - local_xy(39.76, -121.61, 39.76)[0]
        monterosso = local_xy(44.15, 9.65, 44.15)[0] - local_xy(44.15, 9.64, 44.15)[0]
        self.assertAlmostEqual(paradise / hav((39.76, -121.60), (39.76, -121.61)), 1, delta=0.01)
        self.assertAlmostEqual(monterosso / hav((44.15, 9.65), (44.15, 9.64)), 1, delta=0.01)
        wrong = local_xy(44.15, 9.65, 39.765)[0] - local_xy(44.15, 9.64, 39.765)[0]
        self.assertGreater(wrong / monterosso, 1.07)  # fixed 39.765 latitude would overstate distances by ~7% at 44.15


if __name__ == "__main__":
    unittest.main()
