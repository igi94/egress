// Records every native route-dependency query (text, parameters, rows) that the bundled Relate WASM answers for the routes shown on
// Monterosso. tests/analysis_db.py replays them on the native files: databases/monterosso.rl (base graph, blank scenario: road route and
// the road legs of the road–rail option) and databases/analysis/monterosso-combined-disruption.rl (scenario hazards: hazard exposure).
// Usage: node scripts/capture_route_dependency.mjs tests/fixtures/route_dependency_monterosso.json
import { writeFile } from "node:fs/promises";
import { RelateDb } from "../web/vendor/relate/relate.js";
import { bootApp, readTerritory } from "../tests/harness.mjs";
import { routeQueries } from "../web/dependencies.js";
const known = new Set(Object.values(routeQueries)), log = [], original = RelateDb.prototype.execute;
let capturing = null;
RelateDb.prototype.execute = function (query, params) {
  const wire = original.call(this, query, params);
  if (capturing && known.has(query)) log.push({ db: capturing, name: Object.keys(routeQueries).find((k) => routeQueries[k] === query), cypher: query, params: JSON.parse(params), rows: JSON.parse(wire).rows });
  return wire;
};
const app = await bootApp("monterosso"), manifest = await readTerritory("monterosso", "manifest.json");
const cases = [];
for (const [db, scenarioId] of [["base", "blank"], ["analysis", "combined-disruption"]]) {
  app.loadScenario(app.scenarios.find((s) => s.id === scenarioId));
  app.setOrigin(app.nearestTo(manifest.center[0], manifest.center[1]));
  capturing = db;
  const info = app.routeDependencyInfo({ verify: true });
  capturing = null;
  if (!info?.native?.verified) throw Error("route set not verified in Relate for " + scenarioId);
  cases.push({ db, scenario: scenarioId, routes: info.routes, rail_shared_m: info.rail?.with.map((w) => w.access.shared_m + w.later.shared_m) ?? null, checks: info.native.checks.length });
}
await writeFile(process.argv[2], JSON.stringify({ territory: "monterosso", cases, queries: log }));
console.log("recorded", log.length, "queries;", JSON.stringify(cases));
process.exit(0);
