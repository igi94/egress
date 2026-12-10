import assert from "node:assert/strict";
import {rankExitAccess} from "../web/exit-access.js";
export function exerciseExitAccess(rank,assert){
  class Heap{constructor(){this.a=[];}push(k,v){this.a.push([k,v]);}pop(){this.a.sort((a,b)=>b[0]-a[0]);return this.a.pop();}get size(){return this.a.length;}}
  const N=4,eu=[0,1,2],ev=[1,3,3],outStart=[0,1,2,3,3],outEdge=[0,1,2],inStart=[0,0,1,1,3],inEdge=[0,1,2];
  const fixture={N,exits:[{i:3},{i:3}],blk:[0,0,0,0],closed:[0,0,1],eu,ev,inStart,inEdge,outStart,outEdge,etime:[60,120,60],ename:["North road","Middle road","South road"],normalReach:[1,1,1,1],X:[0,0,0,0],Y:[-100,-50,100,0],Heap};
  const r=rank(fixture);assert.equal(r.total_exits,1);assert.equal(r.covered_junctions,4);
  const north=r.results.find(x=>x.cell_id==="R1C1");assert.ok(north.area.startsWith("North"));assert.equal(north.median_minutes_to_nearest_exit,3);
  const south=r.results.find(x=>x.cell_id==="R5C1");assert.ok(south.area.startsWith("South"));assert.equal(south.share_cut_off_pct,100);assert.equal(south.median_minutes_to_nearest_exit,null);assert.equal(south.median_exits_reachable,0);
  assert.ok(r.results.every(x=>x.small_sample));assert.equal(r.results.at(-1).cell_id,south.cell_id);
  const all=rank({...fixture,blk:[0,0,0,1]});assert.ok(all.results.every(x=>x.share_cut_off_pct===100&&x.median_minutes_to_nearest_exit===null));
  assert.equal(rank({...fixture,normalReach:[0,0,0,0]}).error,"No baseline-connected road network.");
  assert.equal(new Set(r.results.map(x=>x.cell_id)).size,r.results.length);
}
exerciseExitAccess(rankExitAccess,assert);
console.log("Exit access directed, orientation, coverage and unreachable cases: PASS");
