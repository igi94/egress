import assert from "node:assert/strict";
import {bootApp} from "./harness.mjs";
const t=process.env.TERRITORY??"paradise",app=await bootApp(t);
const expected={paradise:[[3,1108,1170],[3,2212,0],[3,1401,0]],villasimius:[[2,30,712],[2,895,0],[2,964,1345]],monterosso:[[2,80,0,"Levanto",[80,29,0]],[2,180,0,"Vernazza"],[2,475,0,"Levanto",[475,26,0]]]};
const presets=app.scenarios.filter(s=>s.type!=="blank");assert.equal(presets.length,3);
for(const [i,sc] of presets.entries()){
  app.loadScenario(sc);const [routes,isolated,smoke,rail,phases]=expected[t][i];
  assert.ok(app.state.route?.reachable,sc.id+" starting road corridor");
  assert.equal(app.roadOptions().length,routes,sc.id+" real road corridor count");
  if(t==="paradise"&&sc.id==="camp-fire")assert.deepEqual(app.roadOptions().map(o=>+(o.time/60).toFixed(1)),[12.9,15.2,16.2]);
  assert.equal(app.q("MATCH (j:Junction) WHERE j.isolated = true RETURN count(j) AS n")[0].n,isolated);
  assert.equal(app.q("MATCH (j:Junction) WHERE j.risk > 0.0 RETURN count(j) AS n")[0].n,smoke);
  if(rail)assert.equal(app.railAlternative()?.stations[0]?.name,rail);
  if(phases){const comparison=app.compareFloodPhases().phases;assert.deepEqual(comparison.map(p=>p.effects.isolated_junctions),phases);assert.deepEqual(comparison.map(p=>p.buildings_lost),sc.id==="flood-2011"?[48,2,0]:[255,6,0]);}
  const links=app.state.hazards.filter(h=>h.secondary).length;
  if(links)assert.equal(app.q("MATCH (:HazardEvent)-[:GENERATES_HYPOTHETICALLY]->(:Hazard) RETURN count(*) AS n")[0].n,links);
  const before={closed:[...app.closedEdges],blocked:[...app.blkArray],secondary:app.state.hazards.filter(h=>h.secondary).map(h=>h.secondary)};
  assert.ok(app.applyShared(app.shareState()));
  assert.deepEqual([...app.closedEdges],before.closed);assert.deepEqual([...app.blkArray],before.blocked);
  assert.deepEqual(app.state.hazards.filter(h=>h.secondary).map(h=>h.secondary),before.secondary);
  console.log(t,sc.id,"native preset PASS",routes,"road corridors",rail??"no rail claim");
}
app.loadScenario(app.scenarios.find(s=>s.type==="blank"));assert.equal(app.state.hazards.length,0);assert.equal(app.state.origin,-1);
console.log("All native presets passed:",t);
process.exit(0);
