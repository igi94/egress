// Multimodal infrastructure model: rail lines/stations, ports and ferry terminals, airports/heliports, bus stations.
// Everything here is *theoretical availability from mapped infrastructure*. No schedule, capacity, vehicle or operator
// status exists in the data, and none is inferred. Pure functions: no DOM, no Relate access (testable in Node).

export const MODE_LABEL = { rail: "Rail", water: "Ports and ferry terminals", air: "Airports and heliports", bus: "Bus stations" };
export const MODE_ORDER = ["rail", "water", "air", "bus"];
export const KIND_LABEL = {
  rail_station: "Railway station", rail_halt: "Railway halt", ferry_terminal: "Ferry terminal", harbour: "Harbour", marina: "Marina or landing",
  aerodrome: "Aerodrome", heliport: "Heliport", helipad: "Helipad", bus_station: "Bus station",
};
export const TRANSPORT_NOTICE = "Mapped infrastructure only: services, timetables, capacity, vehicles and permission to use a site are not known.";
export const STATUS_LABEL = {
  exposed: "Inside a modeled hazard area",
  interrupted: "Rail line cut by a modeled hazard",
  possible: "Not affected by modeled hazards · road access found",
  line_clear_no_road: "Not affected by modeled hazards · no modeled road access from your position",
  not_evaluated: "Not affected by modeled hazards · set a position to check road access",
  no_through_line: "Not on a mapped through line leaving the study area",
};

// Geometry is closed-set: a point on a boundary, a segment that only touches a boundary and a segment lying along a
// boundary edge all count as hitting the shape (a tangent hazard edge is still an interference). Coordinates are planar metres.
const EPS = 1e-9;
const cross = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
const within = (v, a, b) => v >= Math.min(a, b) - EPS && v <= Math.max(a, b) + EPS;
const onSegment = (a, b, x, y) => Math.abs(cross(a[0], a[1], b[0], b[1], x, y)) <= 1e-7 * (1 + Math.hypot(b[0] - a[0], b[1] - a[1])) && within(x, a[0], b[0]) && within(y, a[1], b[1]);
export function segmentsIntersect(a, b, c, d) {
  const d1 = cross(a[0], a[1], b[0], b[1], c[0], c[1]), d2 = cross(a[0], a[1], b[0], b[1], d[0], d[1]);
  const d3 = cross(c[0], c[1], d[0], d[1], a[0], a[1]), d4 = cross(c[0], c[1], d[0], d[1], b[0], b[1]);
  if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) return true;
  return onSegment(a, b, c[0], c[1]) || onSegment(a, b, d[0], d[1]) || onSegment(c, d, a[0], a[1]) || onSegment(c, d, b[0], b[1]);
}
export function inPolygon(P, x, y) {
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) if (onSegment(P[j], P[i], x, y)) return true; // boundary counts as inside
  let c = false;
  for (let a = 0, b = P.length - 1; a < P.length; b = a++) {
    if ((P[a][1] > y) !== (P[b][1] > y) && x < ((P[b][0] - P[a][0]) * (y - P[a][1])) / (P[b][1] - P[a][1]) + P[a][0]) c = !c;
  }
  return c;
}
function segmentCircleDistance2(ax, ay, bx, by, cx, cy) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / l)) : 0;
  return (ax + t * dx - cx) ** 2 + (ay + t * dy - cy) ** 2;
}

// shape = { id, circle:{x,y,r} } or { id, poly:[[x,y]...] } in planar metres (same projection as the road graph)
export const pointInShape = (shape, x, y) => shape.circle
  ? (x - shape.circle.x) ** 2 + (y - shape.circle.y) ** 2 <= shape.circle.r ** 2 + EPS
  : inPolygon(shape.poly, x, y);
export function segmentHitsShape(shape, a, b) {
  if (shape.circle) return segmentCircleDistance2(a[0], a[1], b[0], b[1], shape.circle.x, shape.circle.y) <= shape.circle.r ** 2 + EPS;
  const P = shape.poly;
  if (inPolygon(P, a[0], a[1]) || inPolygon(P, b[0], b[1])) return true;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) if (segmentsIntersect(a, b, P[i], P[j])) return true;
  return false;
}

// Parameter intervals [t0, t1] of segment a-b that lie inside the shape (closed set).
function insideIntervals(shape, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (shape.circle) {
    const { x, y, r } = shape.circle, fx = a[0] - x, fy = a[1] - y;
    const A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - r * r;
    if (!A) return C <= 0 ? [[0, 1]] : [];
    const disc = B * B - 4 * A * C;
    if (disc < 0) return [];
    const q = Math.sqrt(disc), t0 = Math.max(0, (-B - q) / (2 * A)), t1 = Math.min(1, (-B + q) / (2 * A));
    return t0 <= t1 ? [[t0, t1]] : [];
  }
  const P = shape.poly, ts = [0, 1];
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const ex = P[i][0] - P[j][0], ey = P[i][1] - P[j][1], den = dx * ey - dy * ex;
    if (Math.abs(den) > 1e-12) {
      const t = ((P[j][0] - a[0]) * ey - (P[j][1] - a[1]) * ex) / den, u = ((P[j][0] - a[0]) * dy - (P[j][1] - a[1]) * dx) / den;
      if (t >= 0 && t <= 1 && u >= -EPS && u <= 1 + EPS) ts.push(t);
    } else if (onSegment(a, b, P[j][0], P[j][1]) || onSegment(a, b, P[i][0], P[i][1])) { // collinear overlap: edge endpoints bound the shared run
      for (const q of [P[j], P[i]]) if (onSegment(a, b, q[0], q[1])) ts.push(dx || dy ? ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy) : 0);
    }
  }
  ts.sort((m, n) => m - n);
  const out = [];
  for (let k = 0; k < ts.length - 1; k++) {
    if (ts[k + 1] - ts[k] <= 1e-12) continue;
    const m = (ts[k] + ts[k + 1]) / 2;
    if (inPolygon(P, a[0] + m * dx, a[1] + m * dy)) out.push([ts[k], ts[k + 1]]);
  }
  return out;
}
// Metres of segment a-b that lie inside the union of the shapes (not the full length of a segment that merely touches one).
export function exposedMetres(shapes, a, b) {
  const iv = shapes.flatMap((s) => insideIntervals(s, a, b)).sort((m, n) => m[0] - n[0]);
  let total = 0, end = -1, start = 0;
  for (const [t0, t1] of iv) {
    if (t0 > end) { if (end >= 0) total += end - start; start = t0; end = t1; } else end = Math.max(end, t1);
  }
  if (end >= 0) total += end - start;
  return total * Math.hypot(b[0] - a[0], b[1] - a[1]);
}

export const isAuxiliary = (flags) => (flags & 4) !== 0;

// Prepare the rail graph (undirected) once per territory. project(lat, lon) -> [x, y] planar metres.
export function prepareRail(rail, project) {
  const n = rail.nodes.length;
  const xy = rail.nodes.map(([, la, lo]) => project(la, lo));
  const adj = Array.from({ length: n }, () => []);
  rail.edges.forEach(([u, v, , flags], k) => { if (!isAuxiliary(flags)) { adj[u].push([v, k]); adj[v].push([u, k]); } });
  return { n, xy, adj, edges: rail.edges, boundary: rail.boundary, bset: new Set(rail.boundary) };
}

// Nodes of the through-line graph that can reach a study-area boundary node without using a blocked edge.
export function railContinuity(model, blockedEdges) {
  const ok = new Uint8Array(model.n), queue = [];
  for (const b of model.boundary) if (!ok[b]) { ok[b] = 1; queue.push(b); }
  for (let h = 0; h < queue.length; h++) {
    for (const [v, k] of model.adj[queue[h]]) if (!ok[v] && !(blockedEdges && blockedEdges[k])) { ok[v] = 1; queue.push(v); }
  }
  return ok;
}

export function railBlockedEdges(model, shapes) {
  const blocked = new Uint8Array(model.edges.length), by = new Map();
  if (!shapes.length) return { blocked, by };
  model.edges.forEach(([u, v, , flags], k) => {
    const a = model.xy[u], b = model.xy[v];
    for (const s of shapes) if (segmentHitsShape(s, a, b)) {
      blocked[k] = 1;
      if (!by.has(s.id)) by.set(s.id, []);
      by.get(s.id).push(k);
    }
  });
  return { blocked, by };
}

/**
 * Evaluate every transport node against the current scenario.
 * input: { nodes (with x,y), rail (prepared), shapes, origin: {x,y}|null, roadSeconds(i)->s|null (scenario),
 *          baseSeconds(i)->s|null (no hazards), blockedJunction(i)->bool }
 * Never says a service runs. `alternative` means: not inside a modeled hazard area, rail continuity unbroken (rail only),
 * and road access from the user's position found (when a position is set).
 */
export function evaluateTransport({ nodes, rail, shapes = [], origin = null, roadSeconds = () => null, baseSeconds = () => null, blockedJunction = () => false }) {
  const { blocked, by } = rail ? railBlockedEdges(rail, shapes) : { blocked: null, by: new Map() };
  const baseOk = rail ? railContinuity(rail, null) : null;
  const nowOk = rail ? railContinuity(rail, blocked) : null;
  const out = nodes.map((node) => {
    const exposedBy = shapes.filter((s) => pointInShape(s, node.x, node.y)).map((s) => s.id);
    const links = node.access ?? [];
    const best = (fn) => links.reduce((m, { i }) => { const t = fn(i); return t != null && (m == null || t < m) ? t : m; }, null);
    const sec = origin ? best(roadSeconds) : null, baseSec = origin ? best(baseSeconds) : null;
    const linkBlocked = links.length > 0 && links.every(({ i }) => blockedJunction(i));
    const roadState = !links.length ? "no_link" : !origin ? "not_evaluated" : sec != null ? "reachable" : linkBlocked ? "blocked" : "unreachable";
    const baseRoad = !links.length ? "no_link" : !origin ? "not_evaluated" : baseSec != null ? "reachable" : "unreachable";
    let railState = null;
    if (node.mode === "rail") {
      const rs = node.rail ? [node.rail.i, ...(node.rail.also ?? [])].filter((r) => rail && rail.adj[r]?.length > 0) : [];
      railState = { on_through_line: rs.length > 0, base_continues: rs.some((r) => baseOk[r]), continues: rs.some((r) => nowOk[r]) };
    }
    let status;
    if (exposedBy.length) status = "exposed";
    else if (railState && !railState.base_continues) status = "no_through_line";
    else if (railState && !railState.continues) status = "interrupted";
    else if (!origin) status = "not_evaluated";
    else if (roadState === "reachable") status = "possible";
    else status = "line_clear_no_road";
    const straight = origin ? Math.round(Math.hypot(node.x - origin.x, node.y - origin.y)) : null;
    return {
      id: node.id, mode: node.mode, kind: node.kind, name: node.name, status, exposed_by: exposedBy,
      road: roadState, road_minutes: sec == null ? null : +(sec / 60).toFixed(1), normal_road: baseRoad, normal_road_minutes: baseSec == null ? null : +(baseSec / 60).toFixed(1),
      straight_line_m: straight, rail: railState,
      alternative: status === "possible", theoretical_only: true,
    };
  });
  return { nodes: out, blockedEdges: blocked, hazardEdges: by, continuity: nowOk, baseContinuity: baseOk };
}

export function summarizeTransport(evalResult, hasPosition) {
  const modes = {};
  for (const mode of MODE_ORDER) {
    const rows = evalResult.nodes.filter((n) => n.mode === mode);
    modes[mode] = {
      mapped: rows.length,
      inside_hazard: rows.filter((n) => n.status === "exposed").length,
      rail_line_cut: rows.filter((n) => n.status === "interrupted").length,
      not_affected: rows.filter((n) => ["possible", "line_clear_no_road", "not_evaluated"].includes(n.status)).length,
      with_road_access: hasPosition ? rows.filter((n) => n.status === "possible").length : null,
      not_affected_no_road_access: hasPosition ? rows.filter((n) => n.status === "line_clear_no_road").length : null,
    };
  }
  return modes;
}


/** Shortest mapped-distance road–rail alternative. The road and rail layers meet only at
 * station links already in ROAD_ACCESS / ON_RAIL. A transfer is a modeled chord, not a
 * verified walking path; no service, permission, frequency or capacity is inferred.
 * Road arcs are directed; rail continuity is physical and bidirectional.
 */
export function findRailAlternative({origin, destination=-1, roadExits=[], allowRoadExit=false, roadXY, roadEdges, roadIncoming, roadBlocked, nodes, rail, blockedRail, shapes=[]}) {
  if(origin<0 || !rail?.edges.length || roadBlocked(origin)) return null;
  const n=roadXY.length;
  const hit=(a,b)=>shapes.some(s=>segmentHitsShape(s,a,b));
  const inside=p=>shapes.some(s=>pointInShape(s,p[0],p[1]));
  const railBad=rail.xy.map(inside);
  const connections=[];
  for(const s of nodes){
    if(s.mode!=="rail"||!s.rail||!["rail_station","rail_halt"].includes(s.kind)||inside([s.x,s.y]))continue;
    const pos=[s.x,s.y];
    for(const {i} of s.access??[]){
      if(i<0||i>=n||roadBlocked(i)||hit(roadXY[i],pos))continue;
      for(const j of new Set([s.rail.i,...(s.rail.also??[])])){
        if(!rail.adj[j]?.length||railBad[j]||hit(pos,rail.xy[j]))continue;
        connections.push({id:s.id,name:s.name||"Unnamed station",i,j,pos,length:Math.hypot(roadXY[i][0]-pos[0],roadXY[i][1]-pos[1])+Math.hypot(rail.xy[j][0]-pos[0],rail.xy[j][1]-pos[1])});
      }
    }
  }
  if(!connections.length)return null;

  // Multi-source Dijkstra with predecessor evidence. Positive weights prevent zero-length cycles.
  const search=(count,starts,adj)=>{
    const dist=new Float64Array(count).fill(Infinity),prev=new Array(count),heap=[];
    const push=(d,k)=>{heap.push([d,k]);let i=heap.length-1;while(i){const p=(i-1)>>1;if(heap[p][0]<=d)break;heap[i]=heap[p];i=p;}heap[i]=[d,k];};
    const pop=()=>{const t=heap[0],l=heap.pop();if(heap.length){let i=0;while(i*2+1<heap.length){let j=i*2+1;if(j+1<heap.length&&heap[j+1][0]<heap[j][0])j++;if(heap[j][0]>=l[0])break;heap[i]=heap[j];i=j;}heap[i]=l;}return t;};
    for(const k of starts)if(k>=0&&k<count&&dist[k]!==0){dist[k]=0;push(0,k);}
    while(heap.length){
      const [d,u]=pop();if(d!==dist[u])continue;
      for(const e of adj(u)){
        const c=d+Math.max(0.001,e.length);
        if(c<dist[e.to]){dist[e.to]=c;prev[e.to]={u,e};push(c,e.to);}
      }
    }
    return {dist,prev};
  };
  const openRoad=fn=>function*(u){if(!roadBlocked(u))for(const e of fn(u))if(!roadBlocked(e.to))yield e;};
  const forward=search(n,[origin],openRoad(roadEdges));
  const targets=(destination>=0?[destination]:allowRoadExit?roadExits:[]).filter(i=>!roadBlocked(i));
  const backward=targets.length?search(n,targets,openRoad(roadIncoming)):null;
  const reachable=connections.filter(c=>Number.isFinite(forward.dist[c.i]));
  if(!reachable.length)return null;
  const railCache=new Map(), railAdj=function*(u){if(!railBad[u])for(const [v,k] of rail.adj[u])if(!blockedRail?.[k]&&!railBad[v])yield {to:v,k,length:rail.edges[k][2]};};
  let best=null;
  const consider=(board,rs,j,alight,target,cost)=>{
    if(!rs.prev[j]||!Number.isFinite(cost)||best&&cost>=best.cost)return;
    best={board,rs,j,alight,target,cost};
  };
  for(const board of reachable){
    let rs=railCache.get(board.j);if(!rs){rs=search(rail.n,[board.j],railAdj);railCache.set(board.j,rs);}
    const initial=forward.dist[board.i]+board.length;
    if(destination<0)for(const j of rail.boundary)if(!railBad[j])consider(board,rs,j,null,"rail_boundary",initial+rs.dist[j]);
    if(backward)for(const alight of connections)if(alight.id!==board.id)
      consider(board,rs,alight.j,alight,destination>=0?"destination":"road_exit",initial+rs.dist[alight.j]+alight.length+backward.dist[alight.i]);
  }
  if(!best)return null;
  const {board,rs,j,alight,target}=best, steps=[];
  const path=(result,end,xy,mode)=>{
    const out=[];for(let i=end;result.prev[i];){const {u,e}=result.prev[i];out.push({mode,k:e.k,length:e.length,from:u,to:i,points:[xy[u],xy[i]]});i=u;}return out.reverse();
  };
  const transfer=(c,direction)=>({mode:"transfer",direction,station_id:c.id,station_name:c.name,road_i:c.i,rail_i:c.j,length:c.length,points:direction==="board"?[roadXY[c.i],c.pos,rail.xy[c.j]]:[rail.xy[c.j],c.pos,roadXY[c.i]]});
  steps.push(...path(forward,board.i,roadXY,"road"),transfer(board,"board"),...path(rs,j,rail.xy,"rail"));
  let targetIndex=j;
  if(alight){
    steps.push(transfer(alight,"alight"));let i=alight.i;
    while(backward.prev[i]){const {u,e}=backward.prev[i];steps.push({mode:"road",k:e.k,length:e.length,from:i,to:u,points:[roadXY[i],roadXY[u]]});i=u;}
    targetIndex=i;
  }
  const totals={road:0,rail:0,transfer:0};for(const step of steps)totals[step.mode]+=step.length;
  return {theoretical_only:true,criterion:"mapped distance, no service times",target,target_index:targetIndex,
    distance_m:Math.round(totals.road+totals.rail+totals.transfer),road_m:Math.round(totals.road),rail_m:Math.round(totals.rail),transfer_m:Math.round(totals.transfer),
    stations:steps.filter(s=>s.mode==="transfer").map(s=>({id:s.station_id,name:s.station_name,direction:s.direction})),steps};
}


/** At most 150 m of the same initial physical road may be shared as local access.
 * This is a conservative graph-based corridor criterion, not proof of distinct
 * bridges, parallel carriageways, or resilience to a real hazard.
 */
export const LOCAL_ACCESS_M=150;
export function localAccessPrefix(ks,length,max=LOCAL_ACCESS_M){
  const prefix=[];let m=0;
  for(const k of ks){const next=m+length(k);if(next>max+1e-6)break;prefix.push(k);m=next;}
  return prefix;
}
export function roadCorridorComparison(a,b,physical,length,max=LOCAL_ACCESS_M){
  const x=a.ks??[],y=b.ks??[];
  const amap=new Map();
  for(const k of x){const id=physical(k);amap.set(id,Math.max(amap.get(id)??0,length(k)));}
  const bmap=new Map();
  for(const k of y){const id=physical(k);bmap.set(id,Math.max(bmap.get(id)??0,length(k)));}
  let shared=0;
  for(const [id,m] of amap)if(bmap.has(id))shared+=Math.min(m,bmap.get(id));
  // Only an identical, short initial approach is exempt. Any later physical
  // segment reuse (even reverse direction or rejoining after a detour) is not.
  let prefix=0,i=0;
  const allowed=new Set();
  for(;i<x.length&&i<y.length&&physical(x[i])===physical(y[i]);i++){
    const m=Math.max(length(x[i]),length(y[i]));
    if(prefix+m>max+1e-6)break;
    prefix+=m;allowed.add(physical(x[i]));
  }
  const aRest=new Set(x.slice(i).map(physical)),bRest=new Set(y.slice(i).map(physical));
  const distinct=x.length>i&&y.length>i&&[...amap.keys()].every(id=>!bmap.has(id)||(allowed.has(id)&&!aRest.has(id)&&!bRest.has(id)));
  const total=m=>[...m.values()].reduce((s,v)=>s+v,0);
  const den=Math.min(total(amap),total(bmap));
  return {distinct,shared_m:shared,shared_access_m:prefix,overlap:den?shared/den:1};
}
/** Greedy, bounded corridor search. Keep the primary route, then search with
 * all non-local physical segments of the accepted routes hard-excluded.
 * This intentionally may return fewer than three; no maximum-flow claim.
 */
export function chooseRoadOptions({primary,candidates=[],search,physical,length,max=3,maxLocalAccess=LOCAL_ACCESS_M}){
  if(!primary?.reachable)return [];
  const accepted=[{...primary,overlap:0,shared_access_m:0}];
  if(!primary.ks.length)return accepted;
  let pool=[...candidates];
  while(accepted.length<max){
    const avoid=new Set();
    for(const r of accepted){
      const prefix=localAccessPrefix(r.ks,length,maxLocalAccess);
      for(const k of r.ks.slice(prefix.length))avoid.add(physical(k));
    }
    if(search)pool.push(...search(avoid));
    let best=null,ratio=0,local=0;
    for(const c of pool){
      if(!c?.reachable||!c.ks.length)continue;
      const comparisons=accepted.map(r=>roadCorridorComparison(r,c,physical,length,maxLocalAccess));
      if(comparisons.some(q=>!q.distinct))continue;
      if(!best||c.weighted<best.weighted){
        best=c;ratio=Math.max(...comparisons.map(q=>q.overlap));local=Math.max(...comparisons.map(q=>q.shared_access_m));
      }
    }
    if(!best)break;
    accepted.push({...best,overlap:ratio,shared_access_m:local});
  }
  return accepted;
}
/** Identify road dependency of a mixed path. Compare actual physical segments
 * across its road legs, not the mere availability of a different mode. */
export function railRoadDependency(rail,roads,physical,length){
  if(!rail)return null;
  const steps=rail.steps??[],firstTransfer=steps.findIndex(s=>s.mode==="transfer");
  const roadKeys=steps.filter(s=>s.mode==="road").map(s=>s.k);
  const accessKeys=steps.slice(0,firstTransfer<0?steps.length:firstTransfer).filter(s=>s.mode==="road").map(s=>s.k);
  const roadSet=new Set(roads.flatMap(r=>r.ks.map(physical)));
  const sharedLength=ks=>{const seen=new Set();let m=0;for(const k of ks){const id=physical(k);if(roadSet.has(id)&&!seen.has(id)){seen.add(id);m+=length(k);}}return m;};
  const shared=sharedLength(roadKeys),access=sharedLength(accessKeys);
  return {shares_road_access:access>0,shares_road_segments:shared>0,shared_road_m:Math.round(shared),shared_access_m:Math.round(access)};
}
