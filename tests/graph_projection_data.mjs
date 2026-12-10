import { readFile } from "node:fs/promises";
import { buildTerritoryGraph } from "../web/territory-graph.js";
import { prepareRail } from "../web/transport.js";
import { ROUTE_COLORS } from "../web/route-render.js";
class MockGraph{
 constructor(){this.ns=new Map();this.es=new Map();this.seq=0;}
 addNode(k,a){if(this.ns.has(k))throw Error("Duplicate node "+k);this.ns.set(k,a);}
 hasNode(k){return this.ns.has(k)}
 addDirectedEdge(s,t,a){this.addDirectedEdgeWithKey("e"+this.seq++,s,t,a)}
 addDirectedEdgeWithKey(k,s,t,a){if(!this.ns.has(s)||!this.ns.has(t)||this.es.has(k))throw Error("Invalid edge "+k+" "+s+" "+t);this.es.set(k,{s,t,...a})}
}
function verifyGraph(model,graph,projection){
 const assert=(cond,msg)=>{if(!cond)throw Error(msg)};
 const paths=[...graph.es.values()].filter(e=>e.relation==="Road").flatMap(e=>e.path);
 assert(paths.length===model.from.length&&new Set(paths).size===model.from.length,"all rendered road paths accounted for");
 const eq=(a,b)=>JSON.stringify([...new Set(a)].sort((x,y)=>x-y))===JSON.stringify([...new Set(b)].sort((x,y)=>x-y));
 for(const z of model.census){
  const edges=[...graph.es.values()].filter(e=>e.s==="zone:"+z.id&&e.relation.startsWith("Contains road node"));
  assert(eq(edges.flatMap(e=>e.memberNodeIndexes),z.junctions),"census membership "+z.id);
 }
 for(const a of model.assets){
  const edges=[...graph.es.values()].filter(e=>e.s==="asset:"+a.id&&e.relation==="Road access");
  assert(edges.length===a.access.length&&a.access.every(({i})=>edges.some(e=>e.t==="junction:"+model.nodes[i][0])),"site access "+a.id);
 }
 for(const h of model.hazards){
  const edges=[...graph.es.values()].filter(e=>e.s==="hazard:"+h.id);
  assert(eq(edges.filter(e=>e.relation.startsWith("Blocks road node")).flatMap(e=>e.memberNodeIndexes),model.hazardJunctions.get(h.id)??[]),"core "+h.id);
  assert(eq(edges.filter(e=>e.relation.startsWith("Risk at road node")).flatMap(e=>e.memberNodeIndexes),model.hazardRiskJunctions?.get(h.id)??[]),"risk "+h.id);
  assert(eq(edges.filter(e=>e.relation==="Blocks segments on stretch").flatMap(e=>e.memberEdgeIndexes),(h.ks??[]).filter(k=>k>=0&&k<model.from.length)),"closure "+h.id);
 }
 for(const e of model.exits)assert([...graph.es.values()].some(x=>x.s==="exit:"+e.i&&x.t==="junction:"+model.nodes[e.i][0]&&x.relation==="Access to exit"),"exit mapping");
 return {retained:projection.keep.reduce((a,b)=>a+b,0),visualNodes:graph.ns.size,visualEdges:graph.es.size,segments:paths.length};
}
const fixture={"nodes":[[100],[101],[102],[103],[104],[105],[106]],"X":[0,1,2,3,4,5,6],"Y":[0,0,0,0,0,0,0],"from":[0,1,1,2,2,3,3,4,4,5,5,6],"to":[1,0,2,1,3,2,4,3,5,4,6,5],"roadName":["Main","Main","Main","Main","Main","Main","Main","Main","Main","Main","Main","Main"],"highway":[1,1,1,1,1,1,1,1,1,1,1,1],"blocked":[0,0,1,1,1,0,0],"closed":[0,0,1,1,1,1,1,1,1,1,0,0],"isolated":[0,0,1,1,1,0,0],"routeEdges":[10],"origin":5,"dest":6,"assets":[{"id":"a","x":1,"y":0,"access":[{"i":1}],"kind":"building","building":true,"zone":"z","isolated":false}],"census":[{"id":"z","paths":[],"junctions":[0,1,2,3,4,5]},{"id":"z2","paths":[],"junctions":[3,4,5,6]}],"exits":[{"i":6,"side":"N","name":"Exit"}],"hazards":[{"id":"h1","lat":2,"lon":0,"label":"Fire 1","ks":[2,3,4,5,6,7]},{"id":"h2","lat":4,"lon":0,"label":"Fire 2","ks":[4,5,6,7,8,9]}],"hazardJunctions":[["h1",[2,3]],["h2",[3,4]]],"hazardRiskJunctions":[["h1",[1,4]],["h2",[2,5]]]};
fixture.hazardJunctions=new Map(fixture.hazardJunctions);fixture.hazardRiskJunctions=new Map(fixture.hazardRiskJunctions);fixture.project=(x,y)=>[x,y];fixture.edgeId=String;
const synthetic=buildTerritoryGraph(new MockGraph(),fixture);console.log("Overlapping hazard membership",verifyGraph(fixture,synthetic.graph,synthetic.projection));
const transportFixture={...fixture,transport:[{id:"station-a",x:1,y:1,access:[{i:1}],rail:{i:0}}],transportStates:[{id:"station-a",status:"exposed",exposed_by:["h1"]}],
 rail:prepareRail({nodes:[[0,1,1],[1,1,2],[2,1,3]],edges:[[0,1,1,0],[1,2,1,0]],boundary:[2]},(x,y)=>[x,y]),railBlocked:new Uint8Array([0,1]),railHazards:new Map([["h1",[1]]]),railRoute:{steps:[{mode:"rail",k:0}]}};
const mixed=buildTerritoryGraph(new MockGraph(),transportFixture);
const edges=[...mixed.graph.es.values()];
if(!mixed.graph.ns.has("rail:2")||!edges.some(e=>e.relation==="Rail segment"&&e.railEdge===0&&e.state==="railCurrent")||!edges.some(e=>e.relation==="Rail segment"&&e.railEdge===1&&e.state==="closed")||!edges.some(e=>e.relation==="Station to rail"&&e.t==="rail:0")||!edges.some(e=>e.relation==="Exposes transport site"&&e.t==="transport:station-a")||!edges.some(e=>e.relation==="Interrupts rail"&&e.t==="rail:2"))throw Error("Multimodal visual topology incomplete");
verifyGraph(transportFixture,mixed.graph,mixed.projection);
console.log("Rail topology and hazard projection passed");
const colored={...fixture,blocked:Array(7).fill(0),closed:Array(12).fill(0),isolated:Array(7).fill(0),hazards:[],hazardJunctions:new Map(),hazardRiskJunctions:new Map(),routeMembership:Array.from({length:12},()=>[])};
colored.routeMembership[0]=["road-1","road-2","rail"];colored.routeMembership[2]=["road-1"];colored.routeMembership[4]=["road-2"];colored.routeMembership[6]=["road-3"];colored.routeMembership[8]=["rail"];
const coloredGraph=buildTerritoryGraph(new MockGraph(),colored);
verifyGraph(colored,coloredGraph.graph,coloredGraph.projection);
const ce=[...coloredGraph.graph.es.values()];
for(const [k,id] of [[0,"road-1"],[2,"road-1"],[4,"road-2"],[6,"road-3"],[8,"rail"]]){
 const e=ce.find(e=>e.relation==="Road"&&e.path.includes(k));if(e?.color!==ROUTE_COLORS[id])throw Error("wrong color for "+id);
}
const shared=ce.filter(e=>e.visualOnly);
if(shared.length!==2||!shared.some(e=>e.color===ROUTE_COLORS["road-2"])||!shared.some(e=>e.color===ROUTE_COLORS.rail)||shared.some(e=>e.path))throw Error("shared route colors missing or logical road duplicated");
console.log("Route colors and shared visual membership passed");
for(const territory of ["paradise","villasimius","monterosso"]){
 const read=async file=>JSON.parse(await readFile(new URL("../web/data/territories/"+territory+"/"+file,import.meta.url),"utf8"));
 const [g,a,census,transportData]=await Promise.all([read("roads.json"),read("assets.json"),read("population.json"),read("transport.json")]);const assets=a.assets;
 const xy=(lat,lon)=>[lon*85000,-lat*110540],pts=g.nodes.map(n=>xy(n[1],n[2]));
 for(const a of assets)[a.x,a.y]=xy(a.lat,a.lon);
 for(const z of census)z.paths=z.polygons.map(poly=>poly.map(ring=>ring.map(([lon,lat])=>xy(lat,lon))));
 const m={nodes:g.nodes,X:pts.map(p=>p[0]),Y:pts.map(p=>p[1]),from:g.edges.map(e=>e[0]),to:g.edges.map(e=>e[1]),roadName:g.edges.map(e=>g.names[e[5]]||""),highway:g.edges.map(e=>e[4]),closed:new Uint8Array(g.edges.length),blocked:new Uint8Array(g.nodes.length),isolated:new Uint8Array(g.nodes.length),routeEdges:[],origin:-1,dest:-1,assets,census,exits:g.exits.map(e=>({i:e[0],side:e[1],name:e[2]})),hazards:[],hazardJunctions:new Map(),project:xy,edgeId:String};
 m.transport=transportData.nodes.map(n=>{const [x,y]=xy(n.lat,n.lon);return {...n,x,y}});m.rail=prepareRail(transportData.rail,xy);
 const {graph,projection}=buildTerritoryGraph(new MockGraph(),m);console.log(territory,verifyGraph(m,graph,projection));
 if([...graph.es.values()].filter(e=>e.relation==="Rail segment").length!==transportData.rail.edges.length)throw Error(territory+" incomplete railway");
 for(const t of m.transport){if(!graph.ns.has("transport:"+t.id))throw Error("Missing transport node");for(const {i} of t.access)if(!graph.hasNode("junction:"+g.nodes[i][0]))throw Error("Missing access junction");}
}
