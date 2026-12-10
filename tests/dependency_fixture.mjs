import assert from "node:assert/strict";

export function fixtureFiles(territory, manifest) {
  const x = 0, a = 1, b = 2, c = 3, disconnected = 4;
  const nodes = [x, a, b, c, disconnected].map((i) => [100 + i, 39 + i * .003, 9]);
  const pairs = [[a, x], [b, a], [c, b], [b, c], [x, a], [a, b]];
  const edges = pairs.map(([u, v], i) => [u, v, 300, 10, 0, i === 1 || i === 5 ? 1 : 0]);
  const access = (i) => ({ i, metres: 0, method: "fixture", confidence: "mapped" });
  const site = (id, kind, building, links, zone = null) => ({
    id, kind, name: id, building, lat: nodes[links[0] ?? 0][1], lon: 9, zone, sourceId: "fixture", access: links.map(access),
  });
  const assets = [
    site("H", "building", true, [b], "Z"), site("K", "clinic", true, [a]),
    site("M", "building", true, [b, x]), site("R", "responder", false, [x]),
    site("U", "building", true, []), site("D", "building", true, [disconnected]),
    ...Array.from({ length: 205 }, (_, i) => site("extra-" + i, "building", true, [b], "Z")),
  ];
  const zones = [{ id: "Z", population: 700, referenceYear: 2021, sourceId: "fixture", polygons: [], junctions: [b, c] }];
  const scenarios = [{ id: "blank", title: "Blank", type: "blank", hazards: [] }];
  return {
    [`data/territories/${territory}/manifest.json`]: { ...manifest, center: [39, 9], projectionOrigin: [39, 9],
      roadBounds: [38.99, 8.99, 39.02, 9.01], analysisBounds: [38.99, 8.99, 39.02, 9.01], defaultScenarioId: "blank" },
    ...Object.fromEntries(Object.entries({
      roads: { nodes, edges, edgeWayIds: [11, 12, 13, 13, 11, 12], highways: ["residential"],
        names: ["Other road", "Bridge road"], exits: [[x, "N", "Fixture exit"]] },
      assets: { assets }, population: zones, scenarios,
      sources: [{ id: "fixture", title: "Synthetic fixture", publisher: "Egress", url: "", license: "", referencePeriod: "2021" }],
      context: { metrics: [], layers: [], notAcquired: [] },
    }).map(([file, value]) => [`data/territories/${territory}/${file}.json`, value])),
  };
}

export async function testFixture(app) {
  const { addHazard, q, dependencyEvidence, compareRestorations, counterfactual, clearHazards } = app;
  const capture = () => ({
    share: app.shareState(), live: structuredClone(app.state), nodes: [...app.blkArray], arcs: [...app.closedEdges],
    dbEdges: q("MATCH ()-[r:ROAD]->() RETURN r.k AS k, r.blocked AS closed ORDER BY k"),
    blockers: q("MATCH (h:Hazard)-[:BLOCKS]->(s:ClosureSegment) RETURN h.id AS id, s.k AS k ORDER BY id, k"),
    flags: q("MATCH (j:Junction) RETURN j.id AS id, j.blocked AS blocked, j.isolated AS isolated ORDER BY id"),
    assets: q("MATCH (a:Asset) RETURN a.id AS id, a.isolated AS isolated, a.response_lost AS response ORDER BY id"),
  });
  assert.equal((await compareRestorations()).eligible, 0);
  addHazard("road", 1, 0, [1, 5], "P");
  addHazard("road", 1, 0, [1, 5], "Q");
  const [p, r] = app.state.hazards.map(({ id }) => id);
  const initial = capture();
  const after = await compareRestorations("buildings");
  assert.deepEqual(after.results.map(({ counts }) => counts.buildings), [0, 0]);
  const same = counterfactual({ reopenHazards: [p] });
  assert.deepEqual(same.delta.assets_regained, []);
  const all = counterfactual({ reopenHazards: [p, r] });
  assert.equal(all.current.isolated_junctions, 2);
  assert.equal(all.current.assets_lost_access.total, 206);
  assert.equal(all.current.assets_lost_access.ids.length, 200);
  assert.equal(all.current.assets_lost_access.truncated, true);
  assert.equal(all.current.zones_with_isolated_junctions.population, 700);
  assert.equal(all.current.service_access_lost.food, null);
  assert.equal(all.current.service_access_lost.healthcare.total, 206);
  assert.equal(all.variant_effects.assets_lost_access.total, 0);
  assert.equal(all.delta.samples.assets_regained.total, 206);
  const direction = counterfactual({ reopenSegments: [{ hazard: p, k: 1 }, { hazard: r, k: 1 }] });
  assert.equal(direction.variant_effects.assets_lost_access.total, 0);
  assert.equal(direction.variant_effects.responder_access_lost.total, 206);
  const overlap = dependencyEvidence("segment", "w12:102>101");
  assert.deepEqual(overlap.links.filter(({ kind }) => kind === "hazard").map(({ id }) => id), [p, r]);
  assert.equal(dependencyEvidence("asset", "H").entity.isolated, true);
  assert.equal(dependencyEvidence("asset", "K").entity.isolated, false);
  assert.equal(dependencyEvidence("asset", "M").entity.isolated, false);
  assert.equal(dependencyEvidence("asset", "D").entity.isolated, false);
  assert.equal(dependencyEvidence("asset", "U").entity.isolated, false);
  const access = dependencyEvidence("asset", "M");
  assert.equal(access.links.filter(({ relation }) => relation === "Accesses").length, 2);
  assert.equal(dependencyEvidence("zone", "Z").paginated_total, 2);
  assert.deepEqual(capture(), initial);

  clearHazards();
  addHazard("road", 1, 0, [1, 5], "P");
  const [single] = app.state.hazards;
  const detailed = (await compareRestorations("buildings", single.id)).results[0];
  assert.equal(detailed.counts.buildings, 206);
  assert.equal(detailed.counts.responders, 206);
  assert.equal(detailed.counts.services, 0);
  assert.equal(detailed.counts.healthcare, 206);
  assert.equal(detailed.counts.food, null);
  assert.equal(detailed.counts.zones, 1);
  assert.equal(detailed.evidence.filter(({ cypher }) => cypher.includes("AS buildings")).length, 2);
  assert.equal(detailed.witness.exit_node, 100);
  assert.equal(detailed.witness.access_node, 102);

  const aborted = new AbortController();
  const pending = compareRestorations("nodes", undefined, aborted.signal);
  aborted.abort();
  assert.deepEqual(await pending, { cancelled: true });
  const stale = compareRestorations();
  addHazard("road", 0, 0, [0, 4], "Independent");
  assert.deepEqual(await stale, { cancelled: true });
  const stillBlocked = (await compareRestorations("nodes", single.id)).results[0];
  assert.equal(stillBlocked.counts.nodes, 0);
  assert.equal(stillBlocked.counts.responders, 0);

  clearHazards();
  addHazard("junction", 0, 0);
  const blockedSource = counterfactual();
  assert.equal(blockedSource.current.responder_access_lost.total, 209);
  assert.equal(blockedSource.current.open_junctions_reaching_exit, 0);
  console.log("Directed dependency fixture passed on actual Relate WASM");
}
