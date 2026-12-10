// Pure unit tests for web/transport.js: hazard geometry, rail continuity and status rules. No browser, no network.
import assert from "node:assert/strict";
import {buildRoadDisplay,roadStrokeStyle,SHARED_ROAD_COLOR,ROUTE_COLORS} from "../web/route-render.js";
import {waterPaintOverrides,WATER_COLOR,WATERWAY_COLOR} from "../web/basemap.js";
import { prepareRail, railContinuity, railBlockedEdges, evaluateTransport, pointInShape, segmentHitsShape, summarizeTransport, exposedMetres, segmentsIntersect, inPolygon, findRailAlternative, chooseRoadOptions, roadCorridorComparison, railRoadDependency } from "../web/transport.js";
const id = (la, lo) => [lo, la];
// A straight line of 5 nodes, 100 m apart, plus a siding that must never count as continuity. Nodes 0 and 4 touch the boundary.
const rail = { nodes: [0, 1, 2, 3, 4, 5].map((i) => [i, 0, i]), edges: [[0, 1, 100, 0], [1, 2, 100, 0], [2, 3, 100, 0], [3, 4, 100, 0], [2, 5, 50, 4]], boundary: [0, 4] };
const m = prepareRail(rail, (la, lo) => [lo * 100, la * 100]);
const circle = (x, y, r, sid = "h1") => ({ id: sid, circle: { x, y, r } });
assert.ok(pointInShape(circle(0, 0, 10), 5, 5) && !pointInShape(circle(0, 0, 10), 9, 9));
assert.ok(segmentHitsShape(circle(50, 0, 5), [0, 0], [100, 0]), "segment crossing a circle without endpoints inside");
assert.ok(!segmentHitsShape(circle(50, 30, 5), [0, 0], [100, 0]));
const square = { id: "p", poly: [[40, -10], [60, -10], [60, 10], [40, 10]] };
assert.ok(segmentHitsShape(square, [0, 0], [100, 0]) && !segmentHitsShape(square, [0, 20], [100, 20]));
// Continuity: all through nodes reach a boundary; the siding node 5 is not on the through graph.
const ok = railContinuity(m, null);
assert.deepEqual([...ok].slice(0, 5), [1, 1, 1, 1, 1]);
assert.equal(ok[5], 0);
// A hazard on edge 1-2 does not stop node 1 (reaches boundary 0) or node 3 (reaches boundary 4), and cuts nothing else.
const { blocked } = railBlockedEdges(m, [circle(150, 0, 20)]);
assert.deepEqual([...blocked], [0, 1, 0, 0, 0]);
// Two cuts isolate the middle: node 2 can no longer reach either boundary.
const two = railBlockedEdges(m, [circle(150, 0, 20, "a"), circle(250, 0, 20, "b")]);
const cont = railContinuity(m, two.blocked);
assert.equal(cont[2], 0); assert.equal(cont[1], 1); assert.equal(cont[3], 1);
// Status rules.
const nodes = [
  { id: "A", mode: "rail", kind: "rail_station", name: "A", x: 100, y: 100, access: [{ i: 1 }], rail: { i: 1 } },
  { id: "B", mode: "rail", kind: "rail_station", name: "B", x: 200, y: 200, access: [{ i: 2 }], rail: { i: 2 } },
  { id: "C", mode: "rail", kind: "rail_station", name: "C", x: 500, y: 0, access: [], rail: { i: 5 } },
  { id: "D", mode: "air", kind: "helipad", name: "D", x: 0, y: 0, access: [{ i: 3 }] },
  { id: "E", mode: "water", kind: "ferry_terminal", name: "", x: 0, y: 0, access: [] },
];
const run = (shapes, origin, sec) => evaluateTransport({ nodes, rail: m, shapes, origin, roadSeconds: (i) => sec[i] ?? null, baseSeconds: () => 60, blockedJunction: () => false });
const by = (r) => Object.fromEntries(r.nodes.map((n) => [n.id, n]));
let r = by(run([], null, {}));
assert.equal(r.A.status, "not_evaluated"); assert.equal(r.C.status, "no_through_line"); assert.equal(r.D.status, "not_evaluated");
assert.ok(r.A.theoretical_only && !r.A.alternative);
r = by(run([], { x: 0, y: 0 }, { 1: 120, 3: 300 }));
assert.equal(r.A.status, "possible"); assert.equal(r.A.road_minutes, 2); assert.equal(r.A.alternative, true);
assert.equal(r.B.status, "line_clear_no_road"); assert.equal(r.B.alternative, false, "no road path from the position: not counted as an alternative");
assert.equal(r.D.status, "possible"); assert.equal(r.E.road, "no_link");
// Hazard sitting on node A exposes it; the hazard cutting both sides of B interrupts it without exposing it.
r = by(run([circle(100, 100, 30)], { x: 0, y: 0 }, { 1: 120, 2: 100 }));
assert.equal(r.A.status, "exposed"); assert.deepEqual(r.A.exposed_by, ["h1"]);
r = by(run([circle(150, 0, 20, "a"), circle(250, 0, 20, "b")], { x: 0, y: 0 }, { 2: 100 }));
assert.equal(r.B.status, "interrupted"); assert.equal(r.B.alternative, false);
const s = summarizeTransport(run([], { x: 0, y: 0 }, { 1: 1, 2: 1, 3: 1 }), true);
assert.equal(s.rail.mapped, 3); assert.equal(s.air.mapped, 1); assert.equal(s.bus.mapped, 0);

// ---- Tangent, coincident and boundary cases (closed-set geometry: the outline belongs to the shape) ----
const near = (x, y, tol = 1e-6) => Math.abs(x - y) <= tol;
const sq = { id: "sq", poly: [[0, 0], [100, 0], [100, 100], [0, 100]] };
// Polygon: edge lying along the outline, touching a corner, touching a side from outside, passing through a vertex.
assert.ok(segmentHitsShape(sq, [-50, 0], [150, 0]), "collinear with the bottom side");
assert.ok(segmentHitsShape(sq, [100, 0], [200, 0]), "starts on a corner and runs away along the line");
assert.ok(segmentHitsShape(sq, [-10, -10], [0, 0]), "ends exactly on a corner");
assert.ok(segmentHitsShape(sq, [100, 50], [200, 50]), "starts on the right side");
assert.ok(segmentHitsShape(sq, [-10, 110], [110, -10]), "crosses the corner (0,100)->(100,0) diagonal region");
assert.ok(!segmentHitsShape(sq, [-10, -1], [150, -1]), "parallel and 1 m outside");
assert.ok(!segmentHitsShape(sq, [101, -50], [101, 150]), "parallel to the right side, 1 m outside");
assert.ok(pointInShape(sq, 0, 50) && pointInShape(sq, 100, 100) && !pointInShape(sq, 100.01, 100));
// Circle: tangent line counts, 1 m outside does not, a chord endpoint on the circle counts.
const cc = circle(0, 0, 10);
assert.ok(segmentHitsShape(cc, [-50, 10], [50, 10]), "tangent to the circle");
assert.ok(!segmentHitsShape(cc, [-50, 10.01], [50, 10.01]), "just outside the circle");
assert.ok(segmentHitsShape(cc, [10, 0], [50, 0]), "starts exactly on the circle");
assert.ok(pointInShape(cc, 10, 0) && !pointInShape(cc, 10.001, 0));
// segmentsIntersect: proper crossing, T-touch, shared endpoint, collinear overlap, collinear disjoint, parallel.
assert.ok(segmentsIntersect([0, 0], [10, 10], [0, 10], [10, 0]));
assert.ok(segmentsIntersect([0, 0], [10, 0], [5, 0], [5, 5]));
assert.ok(segmentsIntersect([0, 0], [10, 0], [10, 0], [20, 5]));
assert.ok(segmentsIntersect([0, 0], [10, 0], [5, 0], [15, 0]));
assert.ok(!segmentsIntersect([0, 0], [10, 0], [11, 0], [20, 0]));
assert.ok(!segmentsIntersect([0, 0], [10, 0], [0, 1], [10, 1]));
// Exposed metres: exact clipping, union (no double count), tangent = 0 length, coincident side = whole side.
assert.ok(near(exposedMetres([sq], [-50, 50], [150, 50]), 100), "through the middle: 100 m inside");
assert.ok(near(exposedMetres([sq], [-50, 0], [150, 0]), 100), "along the bottom side: the 100 m of outline");
assert.ok(near(exposedMetres([sq], [-50, -1], [150, -1]), 0));
assert.ok(near(exposedMetres([sq], [10, 10], [90, 90]), Math.hypot(80, 80)), "fully inside");
assert.ok(near(exposedMetres([cc], [-50, 10], [50, 10]), 0), "tangent line: no length inside");
assert.ok(near(exposedMetres([cc], [-50, 0], [50, 0]), 20), "diameter");
const sq2 = { id: "sq2", poly: [[50, 0], [150, 0], [150, 100], [50, 100]] };
assert.ok(near(exposedMetres([sq, sq2], [-50, 50], [200, 50]), 150), "overlapping shapes counted once (union 0..150)");
assert.ok(near(exposedMetres([], [0, 0], [10, 0]), 0));
// A polygon whose side lies along a segment and a vertex-touching edge are both hits for the road footprint helper too.
assert.ok(inPolygon(sq.poly, 50, 0) && inPolygon(sq.poly, 0, 0) && !inPolygon(sq.poly, -0.5, 50));
// Rail: an edge lying exactly along a polygon side is cut; one that only touches a corner point is cut; one 1 m away is not.
const rs = (x1, y1, x2, y2) => ({ nodes: [[0, y1, x1], [1, y2, x2]], edges: [[0, 1, 100, 0]], boundary: [0, 1] });
const mk = (r) => prepareRail(r, (la, lo) => [lo, la]);
assert.deepEqual([...railBlockedEdges(mk(rs(0, 0, 100, 0)), [sq]).blocked], [1], "edge coincident with a side");
assert.deepEqual([...railBlockedEdges(mk(rs(100, 100, 200, 150)), [sq]).blocked], [1], "edge touching a corner");
assert.deepEqual([...railBlockedEdges(mk(rs(0, -1, 100, -1)), [sq]).blocked], [0], "edge 1 m outside");
console.log("transport unit tests passed (including tangent, coincident and boundary cases)");

const rf={nodes:[[0,0,10],[1,0,100],[2,0,200]],edges:[[0,1,90,0],[1,2,100,0]],boundary:[2]};
const rp=prepareRail(rf,(lat,lon)=>[lon,lat]);
const roadXY=[[0,10],[10,10],[200,10],[210,10]];
const station=(id,x,y,i,j)=>({id,name:id,mode:"rail",kind:"rail_station",x,y,access:[{i}],rail:{i:j}});
const input={origin:0,roadXY,roadExits:[3],roadBlocked:()=>false,roadEdges:i=>i===0?[{to:1,length:10,k:0}]:i===2?[{to:3,length:10,k:1}]:[],
 roadIncoming:i=>i===1?[{to:0,length:10,k:0}]:i===3?[{to:2,length:10,k:1}]:[],
 nodes:[station("A",10,5,1,0),station("B",200,5,2,2)],rail:rp,blockedRail:new Uint8Array(2)};
let mixed=findRailAlternative(input);
assert.equal(mixed.target,"rail_boundary");
assert.deepEqual(mixed.steps.map(s=>s.mode),["road","transfer","rail","rail"]);
assert.equal(mixed.rail_m,190);
assert.equal(mixed.distance_m,210);
assert.equal(mixed.stations[0].name,"A");
mixed=findRailAlternative({...input,destination:3});
assert.deepEqual(mixed.steps.map(s=>s.mode),["road","transfer","rail","rail","transfer","road"]);
assert.equal(mixed.target,"destination");
assert.equal(mixed.target_index,3);
assert.equal(mixed.steps.at(-1).k,1);
assert.deepEqual(mixed.stations.map(s=>s.name),["A","B"]);
assert.equal(findRailAlternative({...input,blockedRail:[0,1]}),null);
assert.equal(findRailAlternative({...input,roadBlocked:i=>i===1}),null);
assert.equal(findRailAlternative({...input,shapes:[circle(10,5,1)]}),null);
assert.equal(findRailAlternative({...input,shapes:[circle(10,8,1)]}),null,"transfer chord crossing hazard");
assert.equal(findRailAlternative({...input,nodes:[]}),null);
assert.equal(findRailAlternative({...input,roadBlocked:i=>i===0}),null);
assert.equal(findRailAlternative({...input,destination:3,nodes:[input.nodes[0]]}),null,"no invented alighting");
assert.equal(findRailAlternative({...input,destination:0}),null,"cannot use the same station to invent a rail loop");
assert.equal(findRailAlternative({...input,destination:3,roadIncoming:()=>[]}),null,"directed onward road access required");
assert.equal(findRailAlternative({...input,rail:prepareRail({...rf,boundary:[]},(lat,lon)=>[lon,lat]),allowRoadExit:true}).target,"road_exit");
assert.equal(findRailAlternative({...input,rail:prepareRail({...rf,boundary:[]},(lat,lon)=>[lon,lat])}),null);
const twoModes={...input,roadEdges:i=>i===0?[{to:1,length:10,k:0},{to:3,length:210,k:2}]:input.roadEdges(i)};
assert.equal(findRailAlternative(twoModes).target,"rail_boundary","a road route does not suppress a rail route");
console.log("rail routing unit tests passed");

const option=(ks,weighted=ks.length)=>({reachable:true,ks,weighted});
const primary=option([0,1,2,3],4),duplicate=option([10,11,12,13],5),late=option([0,1,4,5,6,7,8],8),distinct=option([0,5,6,7],9),third=option([0,8,9,14],10);
const physical=k=>k>=10&&k<=13?k-10:k, length=()=>100;
let choices=chooseRoadOptions({primary,candidates:[duplicate,late,distinct,third],physical,length});
assert.deepEqual(choices.map(r=>r.ks),[primary.ks,distinct.ks,third.ks]);
assert.equal(choices[1].shared_access_m,100);
assert.equal(chooseRoadOptions({primary,candidates:[duplicate,late],physical,length}).length,1,"late divergence is not an alternative");
assert.equal(roadCorridorComparison(primary,option([0,8,2,9]),physical,length).distinct,false,"rejoining a corridor is not independent");
assert.equal(roadCorridorComparison(primary,option([8,12,9]),physical,length).distinct,false,"physical reverse segment reuse rejected");
assert.equal(roadCorridorComparison(primary,option([0]),physical,length).distinct,false,"shortened same corridor is not another route");
let calls=0;
choices=chooseRoadOptions({primary,physical,length,search:avoid=>{calls++;assert.ok(!avoid.has(0));assert.ok(avoid.has(1));return avoid.has(5)?[third]:[distinct];}});
assert.equal(choices.length,3);assert.equal(calls,2);
assert.deepEqual(chooseRoadOptions({primary:{reachable:false},physical,length}),[]);
assert.equal(chooseRoadOptions({primary:option([]),candidates:[third],physical,length}).length,1);
const railDep=railRoadDependency({steps:[{mode:"road",k:0},{mode:"road",k:1},{mode:"transfer"},{mode:"rail"},{mode:"road",k:3}]},[primary],physical,length);
assert.deepEqual(railDep,{shares_road_access:true,shares_road_segments:true,shared_road_m:300,shared_access_m:200});
assert.equal(railRoadDependency({steps:[{mode:"transfer"},{mode:"rail"}]},[primary],physical,length).shares_road_segments,false);
console.log("conservative road corridor unit tests passed");

const laneSegment=(key,a,b,reverse=false)=>({key,a,b,reverse});
const laneRuns=[
 {id:"road-1",segments:[laneSegment("shared",[0,0],[100,0]),laneSegment("blue",[100,0],[150,-40])]},
 {id:"road-2",segments:[laneSegment("shared",[0,0],[100,0]),laneSegment("lilac",[100,0],[150,40])]},
 {id:"road-3",segments:[laneSegment("shared",[100,0],[0,0],true)]},
 {id:"rail",segments:[laneSegment("shared",[0,0],[100,0])]}
];
const unchanged=JSON.stringify(laneRuns),display=buildRoadDisplay(laneRuns);
assert.equal(JSON.stringify(laneRuns),unchanged,"routing input not mutated");
assert.equal(display.strokes.flatMap(s=>s.keys).length,3,"shared road is painted once, not four times");
const common=display.strokes.find(s=>s.keys.includes("shared"));
assert.deepEqual(common.ids,["rail","road-1","road-2","road-3"]);
assert.deepEqual(common.points,[[0,0],[100,0]],"shared centerline stays on mapped geometry");
assert.deepEqual(display.runs[2].points,[[100,0],[0,0]],"reverse traversal has no offset");
assert.equal(roadStrokeStyle(common.ids,null).color,SHARED_ROAD_COLOR);
assert.deepEqual(roadStrokeStyle(common.ids,null).dash,[]);
assert.equal(roadStrokeStyle(common.ids,"rail").color,ROUTE_COLORS.rail);
assert.equal(roadStrokeStyle(common.ids,"rail").alpha,1);
assert.equal(roadStrokeStyle(["road-1"],"rail").alpha,.22);
assert.deepEqual(roadStrokeStyle(["rail"],null).dash,[6,4]);
const tiny=Array.from({length:200},(_,i)=>laneSegment(i,[i*.1,Math.sin(i)*.1],[(i+1)*.1,Math.sin(i+1)*.1]));
const zig=buildRoadDisplay([{id:"road-1",segments:tiny},{id:"rail",segments:tiny.map(s=>({...s}))}]);
assert.equal(zig.strokes.length,1,"short winding shared geometry has one continuous stroke");
assert.deepEqual(zig.strokes[0].points,[tiny[0].a,...tiny.map(s=>s.b)]);
assert.equal(new Set(zig.strokes.flatMap(s=>s.keys)).size,200);
const repeated=buildRoadDisplay([{id:"rail",segments:[laneSegment("a",[0,0],[20,0])]},{id:"rail",segments:[laneSegment("a",[20,0],[0,0],true)]}]);
assert.equal(repeated.strokes.length,1,"repeated arc is drawn once");
const separate=buildRoadDisplay([{id:"road-1",segments:[laneSegment("p",[0,0],[20,0])]},{id:"rail",segments:[laneSegment("q",[0,1],[20,1])]}]);
assert.equal(separate.strokes.length,2,"nearby but distinct geometries never merge");assert.ok(separate.strokes.every(s=>s.ids.length===1));
const later=buildRoadDisplay([{id:"road-1",segments:[laneSegment("a",[0,0],[10,0]),laneSegment("b",[10,0],[20,0]),laneSegment("c",[20,0],[30,0])]},{id:"rail",segments:[laneSegment("x",[10,10],[20,0]),laneSegment("c",[20,0],[30,0])]}]);
assert.equal(later.strokes.flatMap(s=>s.keys).length,4);assert.deepEqual(later.strokes.find(s=>s.keys.includes("c")).ids,["rail","road-1"],"non-prefix common stretch");
console.log("route centerline union tests passed");

const waterLayers=[{id:"sea",type:"fill","source-layer":"water"},{id:"river",type:"line","source-layer":"waterway"},{id:"road",type:"line","source-layer":"transportation"},{id:"label",type:"symbol","source-layer":"water"}];
assert.deepEqual(waterPaintOverrides(waterLayers),[{id:"sea",property:"fill-color",value:WATER_COLOR},{id:"river",property:"line-color",value:WATERWAY_COLOR}]);
assert.equal(waterPaintOverrides([]).length,0);
