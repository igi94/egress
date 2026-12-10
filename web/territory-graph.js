import { hasRole, isService } from "./dependencies.js";
import {projectRoads,ROUTE_STATES} from "./road-projection.js";
import {ROUTE_COLORS} from "./route-render.js";

export const graphNodeKey = (kind, id) => `${kind}:${id}`;
export const graphColors = {
  road: "#778a9f", current: ROUTE_COLORS["road-1"], road2:ROUTE_COLORS["road-2"], road3:ROUTE_COLORS["road-3"], alternative:ROUTE_COLORS["road-2"], closed: "#ff6476", isolated: "#bb95f5",
  hazard: "#ffad66", smoke:"#b9c4cd",damage:"#cfaa78", building: "#b1bdcd", service: "#ffe184", responder: "#86ddf7",
  zone: "#b7aaff", exit: "#6de5b0", transport: "#5fd0c0", railCurrent:ROUTE_COLORS.rail,
};

const siteCategory = (asset) => hasRole(asset, ["responder"]) ? "responder"
  : isService(asset) ? "service" : asset.building ? "building" : asset.kind;

export const graphSiteLabel = (asset) => asset.name || ({
  building: "Building", bridge: "Bridge", responder: "Responder site",
}[siteCategory(asset)] ?? asset.kind?.replaceAll("_", " ") ?? "Mapped site");

// The renderer is a projection; all routing and impact calculations stay on the original Relate graph.
export function buildTerritoryGraph(graph, model) {
 const {nodes,X,Y,from,to,edgeId,roadName,blocked,isolated,routeEdges=[],alternativeEdges=[],origin=-1,dest=-1,assets,transport=[],transportStates=[],rail=null,railBlocked=null,railHazards=null,railRoute=null,census,exits,hazards,hazardJunctions,hazardRiskJunctions=new Map(),project}=model;
 const p=projectRoads(model),nodeRoutes=new Map();
 for(let k=0;k<from.length;k++)for(const id of p.routeIds(k))for(const i of [from[k],to[k]]){
  if(!nodeRoutes.has(i))nodeRoutes.set(i,new Set());nodeRoutes.get(i).add(id);
 }
 const routeState=i=>Object.keys(ROUTE_STATES).find(id=>nodeRoutes.get(i)?.has(id));
 const activeStates=new Set(Object.values(ROUTE_STATES));
 const zoneIds=new Set(census.map(z=>z.id)),keyOf=i=>graphNodeKey("junction",nodes[i][0]),point=i=>[X[i],Y[i]];
 const stretchKey=id=>graphNodeKey("stretch",id);
 const node=(kind,id,category,[x,y],label,size,state,forceLabel=false)=>graph.addNode(graphNodeKey(kind,id),{kind,entityId:id,category,x,y:-y,label,size,state,forceLabel,color:graphColors[state]??graphColors.road,zIndex:activeStates.has(state)||state==="hazard"?5:state==="closed"||state==="isolated"?3:kind==="junction"?0:2});
 const relate=(source,target,relation,state="road",meta={})=>graph.addDirectedEdge(source,target,{relation,state,color:state==="road"?"#354352":graphColors[state]??graphColors.road,size:state==="road"?.35:.75,zIndex:state==="road"?0:3,type:"line",...meta});
 const nodeNames=new Map();
 for(let k=0;k<from.length;k++)if(roadName[k])for(const i of [from[k],to[k]])if(p.keep[i]){if(!nodeNames.has(i))nodeNames.set(i,new Set());nodeNames.get(i).add(roadName[k]);}
 for(let i=0;i<nodes.length;i++)if(p.keep[i]){
  const state=blocked[i]?"closed":i===origin?"current":ROUTE_STATES[routeState(i)]??(isolated[i]?"isolated":"road");
  const label=i===origin?"Your position":i===dest?"Destination":[...(nodeNames.get(i)??[])].slice(0,2).join(" / ");
  node("junction",nodes[i][0],"junction",point(i),label,i===origin||i===dest?5:state==="road"?1.8:2.2,state,i===origin||i===dest);
 }
 // Exact membership for hidden nodes, grouped by the semantic road stretch. The group is not a new geographic assertion.
 const collect=(ids)=>{
  const groups=new Map();
  for(const i of new Set(ids)){
   if(i<0||i>=nodes.length)continue;
   const sid=p.nodeToStretch.get(i),target=sid?stretchKey(sid):keyOf(i);
   if(!groups.has(target))groups.set(target,{sid,ids:[]});
   groups.get(target).ids.push(i);
  }
  return groups;
 };
 const memberships=new Map(census.map(z=>[z.id,collect(z.junctions)]));
 const hazardGroups=new Map(hazards.map(h=>[h.id,{core:collect(hazardJunctions.get(h.id)??[]),risk:collect(hazardRiskJunctions.get(h.id)??[]),segments:new Map()}]));
 const markers=new Set();
 for(const groups of memberships.values())for(const {sid} of groups.values())if(sid)markers.add(sid);
 for(const h of hazards){
  const g=hazardGroups.get(h.id);
  for(const groups of [g.core,g.risk])for(const {sid} of groups.values())if(sid)markers.add(sid);
  for(const k of new Set(h.ks??[])){
   const sid=p.edgeToStretch[k];if(!sid)continue;
   markers.add(sid);
   if(!g.segments.has(sid))g.segments.set(sid,[]);
   g.segments.get(sid).push(k);
  }
 }
 const road=(s,path,source,target,part)=>{
  if(!path.length)return;
  const state=p.state(path[0]),id=edgeId(path[0]);
  const key="road:"+s.id+":"+part+":"+id,routeIds=p.routeIds(path[0]),active=activeStates.has(state);
  // Keep exactly one topology edge. Shared route colors are nested visual strokes
  // with the same endpoints; the overlay has no independent road/path identity.
  const attrs={kind:"stretch",entityId:s.id,relation:"Road",label:s.label,state,routeIds,color:state==="road"?"#354352":graphColors[state],size:active?1.8+(routeIds.length-1)*1.25:state==="road"?.4:.85,zIndex:active?4:state==="road"?0:2,type:active&&routeIds.length===1?"arrow":"line",path};
  graph.addDirectedEdgeWithKey(key,source,target,attrs);
  if(active)for(let j=1;j<routeIds.length;j++){
    const routeId=routeIds[j];
    graph.addDirectedEdgeWithKey(key+":visual:"+routeId,source,target,{kind:"stretch",entityId:s.id,relation:"Route overlay",label:s.label,state:ROUTE_STATES[routeId],routeIds,routeId,visualOnly:true,color:ROUTE_COLORS[routeId],size:1.8+(routeIds.length-j-1)*1.25,zIndex:4+j,type:"line"});
  }
 };
 for(const s of p.stretches.values()){
  const vs=s.vertices,first=vs[0],last=vs.at(-1),interior=vs.length>2;
  // A road with a membership/closure gets one selectable representative. A simple chain without other relations remains an edge.
  const showMarker=markers.has(s.id)||first===last&&interior;
  const mid=interior?vs[Math.floor(vs.length/2)]:null;
  if(showMarker){
   const location=mid==null?[(X[first]+X[last])/2,(Y[first]+Y[last])/2]:point(mid);
   const state=s.states.length===1?s.states[0]:!s.states.includes("closed")?(s.states.find(x=>activeStates.has(x))??"road"):"road";
   node("stretch",s.id,"stretch",location,s.label==="Unnamed road"?"":s.label,2.5,state);
  }
  s.marker=showMarker;
  for(let j=0;j<s.paths.length;j++){
   const path=s.paths[j],u=from[path[0]],v=to[path.at(-1)];
   if(showMarker&&mid!=null){
    const split=path.findIndex(k=>to[k]===mid)+1;
    if(split<=0||split>=path.length)throw Error("Invalid road midpoint");
    road(s,path.slice(0,split),keyOf(u),stretchKey(s.id),j+"a");
    road(s,path.slice(split),stretchKey(s.id),keyOf(v),j+"b");
   }else road(s,path,keyOf(u),keyOf(v),j);
  }
  if(showMarker&&mid==null){
   // A single closed segment retains the true road edge; its semantic marker is linked to its endpoints.
   relate(stretchKey(s.id),keyOf(first),"Road endpoint");
   if(last!==first)relate(stretchKey(s.id),keyOf(last),"Road endpoint");
  }
 }
 for(const z of census){
  const points=z.paths[0]?.[0]?.length?z.paths[0][0]:z.junctions.map(point);if(!points.length)continue;
  const center=points.reduce(([x,y],[a,b])=>[x+a/points.length,y+b/points.length],[0,0]);
  const key=graphNodeKey("zone",z.id);
  node("zone",z.id,"zone",center,"",2.4,z.junctions.some(i=>isolated[i])?"isolated":"road");
  for(const [target,group] of memberships.get(z.id)){
   const lost=group.ids.filter(i=>isolated[i]).length;
   relate(key,target,group.sid?"Contains road nodes on stretch":"Contains road node",lost===group.ids.length?"isolated":"road",{memberNodeIndexes:group.ids,affectedCount:lost});
  }
 }
 const occupied=new Map();
 for(const asset of assets){
  const type=siteCategory(asset),cell=Math.round(asset.x/16)+","+Math.round(asset.y/16),offset=occupied.get(cell)??0;
  occupied.set(cell,offset+1);const angle=offset*2.4,radius=offset?20*Math.sqrt(offset):0;
  const position=[asset.x+Math.cos(angle)*radius,asset.y+Math.sin(angle)*radius],key=graphNodeKey("asset",asset.id);
  node("asset",asset.id,type,position,type!=="building"&&asset.name?graphSiteLabel(asset):"",type==="building"?2:3.8,asset.isolated||asset.responseLost?"isolated":"road");
  for(const {i} of asset.access)relate(key,keyOf(i),"Road access",asset.isolated||asset.responseLost?"isolated":"road");
  const zone=graphNodeKey("zone",asset.zone);if(zoneIds.has(asset.zone)&&graph.hasNode(zone))relate(zone,key,"Contains site");
 }
 const railKeys=new Set(railRoute?.steps.filter(s=>s.mode==="rail").map(s=>s.k)??[]);
 const railNodes=new Set([...railKeys].flatMap(k=>rail.edges[k].slice(0,2)));
 const transferSteps=railRoute?.steps.filter(s=>s.mode==="transfer")??[];
 if(rail){
  for(let i=0;i<rail.n;i++){
   const cut=rail.adj[i]?.length&&rail.adj[i].every(([,k])=>railBlocked?.[k]);
   node("rail",i,"rail",rail.xy[i],rail.bset.has(i)?"Rail boundary":"",rail.bset.has(i)?3:1.6,cut?"closed":railNodes.has(i)?"railCurrent":"transport");
  }
  rail.edges.forEach(([u,v,len,flags],k)=>relate(graphNodeKey("rail",u),graphNodeKey("rail",v),"Rail segment",railBlocked?.[k]?"closed":railKeys.has(k)?"railCurrent":(flags&4)?"road":"transport",{kind:"rail",entityId:u,label:"Rail · "+Math.round(len)+" m",railEdge:k,size:railKeys.has(k)?1.9:.65}));
 }
 for(let n=0;n<transport.length;n++){
  const tn=transport[n],st=transportStates[n]?.status,bad=st==="exposed"||st==="interrupted",key=graphNodeKey("transport",tn.id);
  node("transport",tn.id,"transport",[tn.x,tn.y],tn.name||"",3.6,bad?"closed":"transport");
  for(const {i} of tn.access)relate(key,keyOf(i),"Road access",bad||blocked[i]?"closed":transferSteps.some(s=>s.station_id===tn.id&&s.road_i===i)?"railCurrent":"road");
  if(rail&&tn.rail)for(const i of new Set([tn.rail.i,...(tn.rail.also??[])]))if(i>=0&&i<rail.n)relate(key,graphNodeKey("rail",i),"Station to rail",bad?"closed":transferSteps.some(s=>s.station_id===tn.id&&s.rail_i===i)?"railCurrent":"transport");
 }
 for(const e of exits){
  const key=graphNodeKey("exit",e.i),state=blocked[e.i]?"closed":ROUTE_STATES[routeState(e.i)]??"road";
  node("exit",e.i,"exit",[X[e.i]+42,Y[e.i]-42],e.name==="Unnamed road"?e.side+" exit":e.name,5,state);
  relate(key,keyOf(e.i),"Access to exit",state);
 }
 for(const h of hazards){
  const key=graphNodeKey("hazard",h.id),g=hazardGroups.get(h.id);
  node("hazard",h.id,"hazard",project(h.lat,h.lon),h.label,6,h.kind==="smoke"?"smoke":h.secondary?"damage":"hazard");
  for(const [target,group] of g.core)relate(key,target,group.sid?"Blocks road nodes on stretch":"Blocks road node","closed",{memberNodeIndexes:group.ids});
  for(const [target,group] of g.risk)relate(key,target,group.sid?"Risk at road nodes on stretch":"Risk at road node",h.kind==="smoke"?"smoke":"hazard",{memberNodeIndexes:group.ids});
  for(const [sid,ks] of g.segments)relate(key,stretchKey(sid),"Blocks segments on stretch","closed",{memberEdgeIndexes:ks});
  for(const t of transportStates)if(t.exposed_by?.includes(h.id))relate(key,graphNodeKey("transport",t.id),"Exposes transport site","closed");
  if(rail)for(const i of new Set((railHazards?.get(h.id)??[]).flatMap(k=>rail.edges[k].slice(0,2))))relate(key,graphNodeKey("rail",i),"Interrupts rail","closed");
 }
 for(const h of hazards){if(!h.secondary)continue;const parent=hazards.find(x=>x.eventKey===h.secondary.parent&&!x.secondary);if(parent)relate(graphNodeKey("hazard",parent.id),graphNodeKey("hazard",h.id),"Hypothetical secondary effect",h.kind==="smoke"?"smoke":"damage");}
 return {graph,projection:p};
}

export function relaxTerritoryGraph(graph, previous=new Map()){
 const keys=graph.nodes(),index=new Map(keys.map((k,i)=>[k,i])),n=keys.length;
 if(!n)return new Map();
 const x=new Float64Array(n),y=new Float64Array(n),fixed=new Uint8Array(n),mass=new Float64Array(n);
 let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
 keys.forEach((key,i)=>{const a=graph.getNodeAttributes(key);x[i]=a.x;y[i]=a.y;minX=Math.min(minX,a.x);maxX=Math.max(maxX,a.x);minY=Math.min(minY,a.y);maxY=Math.max(maxY,a.y);});
 const scale=1000/Math.max(1,maxX-minX,maxY-minY);
 keys.forEach((key,i)=>{const p=previous.get(key);if(p){x[i]=p.x;y[i]=p.y;fixed[i]=1;}else{x[i]=(x[i]-minX)*scale+Math.sin(i*2.399963)*.6;y[i]=(y[i]-minY)*scale+Math.cos(i*2.399963)*.6;}});
 const edges=[];graph.forEachEdge((k,a,s,t)=>{const u=index.get(s),v=index.get(t);if(u!==v&&!a.visualOnly){edges.push([u,v,a.relation==="Road"?1:.16]);mass[u]++;mass[v]++;}});
 const dx=new Float64Array(n),dy=new Float64Array(n),cell=9;
 for(let step=0;step<12;step++){
  dx.fill(0);dy.fill(0);
  const grid=new Map();
  for(let i=0;i<n;i++){const k=Math.floor(x[i]/cell)+":"+Math.floor(y[i]/cell),b=grid.get(k)??{n:0,x:0,y:0};b.n++;b.x+=x[i];b.y+=y[i];grid.set(k,b);}
  for(let i=0;i<n;i++){const b=grid.get(Math.floor(x[i]/cell)+":"+Math.floor(y[i]/cell));
    if(b.n>1){let u=x[i]-b.x/b.n,v=y[i]-b.y/b.n,d=Math.hypot(u,v);if(d<.1){u=Math.sin(i*2.399963);v=Math.cos(i*2.399963);d=1;}const f=Math.min(3,Math.log2(b.n)*.75);dx[i]+=u/d*f;dy[i]+=v/d*f;}}
  for(const [u,v,w] of edges){const a=x[v]-x[u],b=y[v]-y[u],d=Math.max(.1,Math.hypot(a,b)),f=Math.max(-1,Math.min(1,(d-7)*.035))*w;dx[u]+=a/d*f;dy[u]+=b/d*f;dx[v]-=a/d*f;dy[v]-=b/d*f;}
  for(let i=0;i<n;i++)if(!fixed[i]){const k=Math.max(1,Math.sqrt(mass[i]));x[i]+=Math.max(-3,Math.min(3,dx[i]/k));y[i]+=Math.max(-3,Math.min(3,dy[i]/k));}
 }
 const positions=new Map();keys.forEach((key,i)=>{const p={x:x[i],y:y[i]};graph.mergeNodeAttributes(key,p);positions.set(key,p);});return positions;
}
