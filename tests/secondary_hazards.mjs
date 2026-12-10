import assert from "node:assert/strict";
import * as S from "../web/secondary-hazards.js";
export function exerciseSecondary(S,assert){
  const smoke={direction:0,distance:2000,width:800,intensity:.5};
  const north=S.smokePolygon([0,0],smoke),south=S.smokePolygon([0,0],{...smoke,direction:180}),east=S.smokePolygon([0,0],{...smoke,direction:90});
  assert.equal(Math.min(...north.map(p=>p[1])),-2000);
  assert.equal(Math.max(...south.map(p=>p[1])),2000);
  assert.equal(Math.max(...east.map(p=>p[0])),2000);
  assert.deepEqual(S.smokePolygon([0,0],{...smoke,direction:360}),north);
  for(const dir of [0,45,90,135,180,225,270,315]){
    const p=S.smokePolygon([100,300],{...smoke,direction:dir});
    const a=dir*Math.PI/180,forward=[Math.sin(a),-Math.cos(a)],axis=p.map(([x,y])=>(x-100)*forward[0]+(y-300)*forward[1]);
    assert.ok(Math.abs(Math.max(...axis)-2000)<1e-8);
  }
  for(const bad of [{...smoke,distance:0},{...smoke,direction:-1},{...smoke,width:Infinity},{...smoke,intensity:2}])assert.throws(()=>S.validateSmoke(bad));
  const weights=S.smokeWeights({affected:[0,1],ks:[0,1],eu:[1,3],ev:[2,4],blocked:[0,1,0,0,0]},.5);
  assert.deepEqual(weights,[{i:0,w:.5},{i:2,w:.5},{i:3,w:.5},{i:4,w:.5}]);
  const events=[{id:"fire-1",kind:"fire"},{id:"flood-1",kind:"flood"}];
  const effects=[{id:"s",parent:"fire-1",parentLabel:"Fire",type:"smoke",params:smoke},{id:"d",parent:"flood-1",parentLabel:"Flood",type:"debris"},{id:"b",parent:"flood-1",parentLabel:"Flood",type:"bridge_damage"}];
  const valid=S.validateEffects(effects,events);
  assert.equal(valid.length,3);
  assert.deepEqual(S.afterPrimaryRemoval(valid,"fire-1").map(e=>e.id),["d","b"]);
  assert.equal(S.afterPrimaryRemoval(valid,"flood-1").length,3);
  assert.equal(S.validateEffects(valid.filter(e=>e.type!=="smoke"),[]).length,2);
  assert.throws(()=>S.validateEffects(valid,[]));
  assert.throws(()=>S.validateEffects([...valid,valid[0]],events));
  assert.throws(()=>S.validateEffects([{...valid[0],id:"s2",parent:"flood-1"}],events));
  assert.deepEqual(S.phaseVariants(events,valid),{active:{reopen:[]},waterReceded:{reopen:["flood-1"]},damageRepaired:{reopen:["flood-1","d","b"]}});
  assert.deepEqual(S.phaseVariants([...events,{id:"other",kind:"flood"}],[...valid,{id:"other-debris",parent:"other",parentLabel:"Other flood",type:"debris"}],"flood-1").damageRepaired.reopen,["flood-1","d","b"]);
  assert.throws(()=>S.validateEffects([{...valid[1],parent:"b"},valid[2]],events));
  assert.throws(()=>S.validateEffects([valid[1],{...valid[2],parentLabel:"Conflicting label"}],events));
  const rel=S.secondaryRelations([events[0]],valid);
  assert.equal(rel[0].source_active,true);assert.equal(rel[1].source_active,false);
  assert.ok(rel.every(r=>r.relation==="GENERATES_HYPOTHETICALLY"));
}
exerciseSecondary(S,assert);
console.log("Secondary hazard geometry, weights, validation, provenance and persistence PASS");
