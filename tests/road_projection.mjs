import assert from "node:assert/strict";
import {projectRoads,nearestGraphNode} from "../web/road-projection.js";
function assertProjection(model,p){
 const assert=(b,m)=>{if(!b)throw Error(m)};
 const seen=new Set(),mapped=new Set();
 for(const s of p.stretches.values())for(const path of s.paths){
  assert(path.length>0,"empty path");assert(p.keep[model.from[path[0]]]&&p.keep[model.to[path.at(-1)]],"path endpoints retained");
  for(let j=0;j<path.length;j++){
   const k=path[j];assert(!seen.has(k),"duplicate segment");seen.add(k);
   assert(p.edgeToStretch[k]===s.id,"reverse segment mapping");
   assert(p.state(k)===p.state(path[0]),"state transition compressed");
   assert((model.roadName[k]??"")===(model.roadName[path[0]]??""),"road name transition");
   if(j)assert(model.to[path[j-1]]===model.from[k],"non-contiguous directed path");
  }
 }
 assert(seen.size===model.from.length,"all original directed segments accounted for");
 for(const [i,sid] of p.nodeToStretch){assert(!p.keep[i]&&p.stretches.get(sid).vertices.includes(i),"reversible node mapping");mapped.add(i);}
 assert(mapped.size+p.keep.reduce((a,b)=>a+b,0)===model.nodes.length,"all junctions represented");
 for(const a of model.assets??[])for(const {i} of a.access)assert(p.keep[i],"asset access endpoint removed");
 for(const e of model.exits??[])assert(p.keep[e.i],"exit endpoint removed");
 if(model.origin>=0)assert(p.keep[model.origin],"origin removed");if(model.dest>=0)assert(p.keep[model.dest],"destination removed");
}
function fixture(n,edges,opts={}){
 return {nodes:Array.from({length:n},(_,i)=>[i]),from:edges.map(e=>e[0]),to:edges.map(e=>e[1]),roadName:edges.map(e=>e[2]??"Main"),highway:edges.map(e=>e[3]??1),blocked:Array(n).fill(0),isolated:Array(n).fill(0),closed:Array(edges.length).fill(0),routeEdges:[],assets:[],exits:[],...opts};
}
const fixtures=[{"nodes":[[0],[1],[2],[3],[4],[5]],"from":[0,1,2,3,4],"to":[1,2,3,4,5],"roadName":["Main","Main","Main","Main","Main"],"highway":[1,1,1,1,1],"blocked":[0,0,0,0,0,0],"isolated":[0,0,0,0,0,0],"closed":[0,0,0,0,0],"routeEdges":[0,1,2,3,4],"assets":[],"exits":[],"origin":0,"dest":5},{"nodes":[[0],[1],[2],[3]],"from":[0,1,1,2,2,3],"to":[1,0,2,1,3,2],"roadName":["Main","Main","Main","Main","Main","Main"],"highway":[1,1,1,1,1,1],"blocked":[0,0,0,0],"isolated":[0,0,0,0],"closed":[0,0,0,0,0,0],"routeEdges":[],"assets":[],"exits":[]},{"nodes":[[0],[1],[2],[3],[4]],"from":[0,1,2,2],"to":[1,2,3,4],"roadName":["Main","Main","Main","Main"],"highway":[1,1,1,1],"blocked":[0,0,0,0,0],"isolated":[0,0,0,0,0],"closed":[0,0,0,0],"routeEdges":[],"assets":[{"access":[{"i":1}]}],"exits":[]},{"nodes":[[0],[1],[2],[3]],"from":[0,1,2,3],"to":[1,2,3,0],"roadName":["Main","Main","Main","Main"],"highway":[1,1,1,1],"blocked":[0,0,0,0],"isolated":[0,0,0,0],"closed":[0,0,0,0],"routeEdges":[],"assets":[],"exits":[]},{"nodes":[[0],[1],[2],[3]],"from":[0,1,1,2],"to":[1,2,2,3],"roadName":["Main","Main","Main","Main"],"highway":[1,1,1,1],"blocked":[0,0,0,0],"isolated":[0,0,0,0],"closed":[0,0,0,0],"routeEdges":[],"assets":[],"exits":[]},{"nodes":[[0],[1],[2],[3],[4]],"from":[0,1,2,3],"to":[1,2,3,4],"roadName":["Main","Main","Main","Main"],"highway":[1,1,1,1],"blocked":[0,0,1,0,0],"isolated":[0,0,1,0,0],"closed":[0,1,1,0],"routeEdges":[],"assets":[],"exits":[]},{"nodes":[[0],[1],[2],[3]],"from":[0,2,2],"to":[1,1,3],"roadName":["Main","Main","Main"],"highway":[1,1,1],"blocked":[0,0,0,0],"isolated":[0,0,0,0],"closed":[0,0,0],"routeEdges":[],"assets":[],"exits":[]},{"nodes":[[0],[1],[2]],"from":[0,1],"to":[1,2],"roadName":["A","B"],"highway":[1,1],"blocked":[0,0,0],"isolated":[0,0,0],"closed":[0,0],"routeEdges":[],"assets":[],"exits":[]},{"nodes":[[0],[1],[2],[3]],"from":[0,1,2,3,2,1],"to":[1,2,3,2,1,0],"roadName":["Main","Main","Main","Main","Main","Main"],"highway":[1,1,1,1,1,1],"blocked":[0,0,0,0],"isolated":[0,0,0,0],"closed":[0,0,0,0,0,0],"routeEdges":[0,1,2],"assets":[{"access":[{"i":2}]}],"exits":[]},{"nodes":[[0],[1],[2]],"from":[0,0,1],"to":[0,1,2],"roadName":["Main","Main","Main"],"highway":[1,1,1],"blocked":[0,0,0],"isolated":[0,0,0],"closed":[0,0,0],"routeEdges":[],"assets":[],"exits":[]}];
for(const m of fixtures)assertProjection(m,projectRoads(m));
assert.equal(projectRoads(fixtures[0]).stretches.size,1);
assert.equal(projectRoads(fixtures[1]).keep.reduce((a,b)=>a+b,0),2);
assert.equal(nearestGraphNode([{key:"a",x:4,y:3},{key:"b",x:7,y:0}],0,0,22),"a");
assert.equal(nearestGraphNode([{key:"a",x:30,y:0}],0,0,22),null);
console.log("Road projection fixtures passed");

const memberships=fixture(6,[[0,1],[1,2],[2,3],[3,4],[4,5]],{origin:0,dest:5,routeMembership:[["road-1","rail"],["road-1"],["road-2"],["road-3"],["rail"]]});
const projectedMemberships=projectRoads(memberships);
assertProjection(memberships,projectedMemberships);
assert.equal(projectedMemberships.keep[1],1,"split when shared rail access ends");
assert.deepEqual(projectedMemberships.routeIds(0),["road-1","rail"]);
assert.deepEqual([0,1,2,3,4].map(projectedMemberships.state),["current","current","road2","road3","railCurrent"]);
assert.equal(projectedMemberships.stretches.size,5);
