// Pure directed road evaluation and deterministic scenario thumbnails. Not native/browser execution.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import * as trans from "../web/transport.js";
import * as SH from "../web/secondary-hazards.js";

function createEvaluator(app,g,lat0,trans,SH){
const geom=app.slice(app.indexOf("function curveXY("),app.indexOf("function addAffectedJunctions("));
const routing=app.slice(app.indexOf("class Heap {"),app.indexOf("function runs(ks)"));
return new Function("g","lat0","trans","SH",String.raw`
const {chooseRoadOptions,inPolygon,segmentsIntersect}=trans,C0=Math.cos(lat0*Math.PI/180),toXY=(lat,lon)=>[lon*111320*C0,-lat*110540],fromXY=(x,y)=>[-y/110540,x/(111320*C0)],HANDLE_K=1/6;
const N=g.nodes.length,E=g.edges.length,X=new Float64Array(N),Y=new Float64Array(N),eu=new Int32Array(E),ev=new Int32Array(E),etime=new Float64Array(E),elen=new Float64Array(E),ename=[],edgeSeg=new Int32Array(E),outStart=new Int32Array(N+1),outEdge=new Int32Array(E),inbound=Array.from({length:N},()=>[]),seg=new Map();
g.nodes.forEach((n,i)=>{[X[i],Y[i]]=toXY(n[1],n[2]);});
g.edges.forEach((e,k)=>{eu[k]=e[0];ev[k]=e[1];elen[k]=e[2];etime[k]=e[2]/e[3];ename[k]=g.names[e[5]]||"";outStart[eu[k]+1]++;inbound[ev[k]].push(k);const id=Math.min(eu[k],ev[k])*100003+Math.max(eu[k],ev[k]);if(!seg.has(id))seg.set(id,seg.size);edgeSeg[k]=seg.get(id)});
for(let i=0;i<N;i++)outStart[i+1]+=outStart[i];const fill=outStart.slice();for(let k=0;k<E;k++)outEdge[fill[eu[k]]++]=k;
const exits=g.exits.map(([i,side,name])=>({i,side,name:name||"Unnamed road"})),risk=new Float32Array(N),blk=new Uint8Array(N),closed=new Uint8Array(E);
let route=null,ranked=[],origin=-1,dest=-1;
const snap=pt=>{const [x,y]=toXY(...pt);let best=Infinity,idx=-1;for(let i=0;i<N;i++){const d=(X[i]-x)**2+(Y[i]-y)**2;if(d<best){best=d;idx=i;}}return idx;};
`+geom+"\n"+routing+String.raw`
function reached(){const seen=new Uint8Array(N),queue=[];for(const e of exits)if(!blk[e.i]&&!seen[e.i]){seen[e.i]=1;queue.push(e.i);}for(let n=0;n<queue.length;n++){const v=queue[n];for(const k of inbound[v]){const u=eu[k];if(!seen[u]&&!blk[u]&&!closed[k]){seen[u]=1;queue.push(u);}}}return seen;}
const normal=reached();
function calculate(sc,ignore=()=>false){
  blk.fill(0);closed.fill(0);risk.fill(0);
  const shapes=[],hits=[];
  for(const h of sc.hazards){if(ignore(h))continue;const i=snap(h.at),[,la,lo]=g.nodes[i];let fp={affected:[],ks:[]};
    const color=h.secondary?"#cfaa78":h.kind==="fire"?"#ff8a1f":h.kind==="flood"?"#56c9f5":"#ff5c71";
    if(h.kind==="roadname"){for(let k=0;k<E;k++)if(ename[k]===h.name&&Math.hypot(X[eu[k]]-X[i],Y[eu[k]]-Y[i])<(h.r||3000))fp.ks.push(k);shapes.push({ks:fp.ks,color});}
    else if(h.kind==="road"){fp.ks=h.ks;shapes.push({ks:fp.ks,color});}
    else if(h.kind==="junction"){fp.affected=[i];shapes.push({center:[X[i],Y[i]],radius:20,color});}
    else if(["fire","flood","zone"].includes(h.kind)){fp=areaFootprint(la,lo,h.r||450,h.curve);shapes.push(h.curve?{points:curveXY(h.curve).P,color}:{center:[X[i],Y[i]],radius:h.r||450,color});}
    fp.affected.forEach(j=>blk[j]=1);fp.ks.forEach(k=>closed[k]=1);hits.push({label:h.label||h.kind,arcs:fp.ks.length,nodes:fp.affected.length});
    if(h.smoke){const center=h.curve?curveCentre(h.curve):[la,lo],p=SH.smokePolygon(toXY(...center),h.smoke),sm=polygonFootprint(p);for(const r of SH.smokeWeights({...sm,eu,ev,blocked:new Uint8Array(N)},h.smoke.intensity))risk[r.i]=Math.max(risk[r.i],r.w);shapes.push({points:p,color:"#b9c4cd",smoke:true});hits.push({label:"smoke",arcs:sm.ks.length,nodes:sm.affected.length});}
  }
  const now=reached();let isolated=0;for(let i=0;i<N;i++)if(normal[i]&&!now[i])isolated++;
  origin=snap(sc.origin);const r=dijkstra(origin,true),r0=dijkstra(origin,false);ranked=exits.map(e=>({...e,...summarize(r,e.i,origin)})).sort((a,b)=>a.weighted-b.weighted);route=ranked[0];
  const baseline=exits.map(e=>({...e,...summarize(r0,e.i,origin)})).sort((a,b)=>a.weighted-b.weighted)[0],options=computeRoadOptions();
  return {origin,blocked:!!blk[origin],reachable:ranked.filter(x=>x.reachable).length,isolated,options,shapes,hits,baseline:baseline.name,exposureNodes:risk.reduce((s,v)=>s+(v>0),0),normal,now};
}
function preview(sc,r){
  const W=800,H=450,center=[X[r.origin],Y[r.origin]],radius=sc.viewRadius??5000,pts=[center],major=new Set(["motorway","trunk","primary","secondary","tertiary"]);
  for(const h of r.shapes){if(h.points)pts.push(...h.points);else if(h.center){pts.push([h.center[0]-h.radius,h.center[1]-h.radius],[h.center[0]+h.radius,h.center[1]+h.radius]);}else for(const k of h.ks??[])pts.push([X[eu[k]],Y[eu[k]]],[X[ev[k]],Y[ev[k]]]);}
  for(const o of r.options)for(const j of o.nodes)if(Math.hypot(X[j]-center[0],Y[j]-center[1])<=radius)pts.push([X[j],Y[j]]);
  const pad=Math.max(500,radius*.14),minx=Math.min(...pts.map(p=>p[0]))-pad,maxx=Math.max(...pts.map(p=>p[0]))+pad,miny=Math.min(...pts.map(p=>p[1]))-pad,maxy=Math.max(...pts.map(p=>p[1]))+pad,s=Math.min(W/(maxx-minx),H/(maxy-miny))*.96,cx=(minx+maxx)/2,cy=(miny+maxy)/2;
  const px=(x,y)=>[Math.round(W/2+(x-cx)*s),Math.round(H/2+(y-cy)*s)],node=i=>px(X[i],Y[i]),seen=new Set(),paths=["",""];
  for(let k=0;k<E;k++){const id=edgeSeg[k];if(seen.has(id))continue;seen.add(id);const a=node(eu[k]),b=node(ev[k]);if(Math.max(a[0],b[0])<0||Math.min(a[0],b[0])>W||Math.max(a[1],b[1])<0||Math.min(a[1],b[1])>H||a[0]===b[0]&&a[1]===b[1])continue;paths[major.has(g.highways[g.edges[k][4]])?1:0]+="M"+a.join(",")+"L"+b.join(",");}
  let out='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450"><rect width="800" height="450" fill="#172930"/><g fill="none" stroke-linecap="round"><path stroke="#4b6870" stroke-width=".8" d="'+paths[0]+'"/><path stroke="#8ba4ac" stroke-width="1.7" d="'+paths[1]+'"/></g>';
  for(const h of r.shapes){if(h.points){const d=h.points.map(([x,y])=>px(x,y).join(",")).join(" ");out+='<polygon points="'+d+'" fill="'+h.color+'" fill-opacity="'+(h.smoke?.23:.33)+'" stroke="'+h.color+'" stroke-width="2" '+(h.smoke?'stroke-dasharray="6 4"':'')+'/>';}else if(h.center){const p=px(...h.center);out+='<circle cx="'+p[0]+'" cy="'+p[1]+'" r="'+Math.max(3,Math.round(h.radius*s))+'" fill="'+h.color+'" fill-opacity=".32" stroke="'+h.color+'" stroke-width="2"/>';}else if(h.ks?.length){let d="";for(const k of h.ks)d+="M"+node(eu[k]).join(",")+"L"+node(ev[k]).join(",");out+='<path d="'+d+'" stroke="'+h.color+'" stroke-width="4" fill="none"/>';}}
  r.options.forEach((o,i)=>{const d=o.nodes.map((j,n)=>(n?"L":"M")+node(j).join(",")).join("");out+='<path d="'+d+'" stroke="#13242d" stroke-width="5.5" fill="none" stroke-linejoin="round"/><path d="'+d+'" stroke="'+["#3ea6ff","#a6db68","#edc16c"][i]+'" stroke-width="3.3" fill="none" stroke-linejoin="round"/>';});
  const p=node(r.origin);return out+'<circle cx="'+p[0]+'" cy="'+p[1]+'" r="7" stroke="#fff" stroke-width="2" fill="#3ea6ff"/></svg>\n';
}
return {calculate,preview};
`)(g,lat0,trans,SH);
}
// Bearing of each actual corridor at the first road node at least 900 m from the origin.
// This is a local visual-composition check, not a safety or independence metric.
function corridorBearingGap(g, result){
  const o=g.nodes[result.origin],c=Math.cos(o[1]*Math.PI/180);
  const bearings=result.options.map(p=>{
    const j=p.nodes.find(i=>Math.hypot((g.nodes[i][1]-o[1])*110540,(g.nodes[i][2]-o[2])*111320*c)>=900)??p.nodes.at(-1),q=g.nodes[j];
    return (Math.atan2((q[2]-o[2])*c,q[1]-o[1])*180/Math.PI+360)%360;
  });
  let gap=180;
  for(let i=0;i<bearings.length;i++)for(let j=i+1;j<bearings.length;j++){const d=Math.abs(bearings[i]-bearings[j]);gap=Math.min(gap,d,360-d);}
  return bearings.length>1?gap:0;
}
const app=await readFile("web/app.js","utf8");
const expected={paradise:[3,3,3],villasimius:[2,2,2],monterosso:[2,2,2]};
const minBearingGap={"paradise":[50,110,90],"villasimius":[170,115,165],"monterosso":[175,165,175]};
for(const id of Object.keys(expected)){
 const dir="web/data/territories/"+id+"/";
 const [g,m,scs]=await Promise.all(["roads","manifest","scenarios"].map(async n=>JSON.parse(await readFile(dir+n+".json","utf8"))));
 const engine=createEvaluator(app,g,m.projectionOrigin[0],trans,SH);
 assert.equal(scs.length,4);assert.equal(scs.at(-1).type,"blank");
 for(const [i,sc] of scs.filter(s=>s.type!=="blank").entries()){
  const r=engine.calculate(sc);assert.equal(r.blocked,false);assert.equal(r.options.length,expected[id][i]);assert.ok(r.hits.every(h=>h.arcs||h.nodes));
  const gap=corridorBearingGap(g,r);assert.ok(gap>=minBearingGap[id][i],`${id}/${sc.id}: divergent corridors (${gap.toFixed(1)}°)`);
  if(id==="paradise"&&sc.id==="camp-fire")assert.deepEqual(r.options.map(o=>+(o.time/60).toFixed(1)),[12.9,15.2,16.2]);
  const path="web/previews/"+id+"-"+sc.id+".svg",preview=engine.preview(sc,r);
  if(process.argv.includes("--write-previews"))await writeFile(path,preview);else assert.equal(await readFile(path,"utf8"),preview,"thumbnail matches exact configuration");
  console.log(id,sc.id,r.options.map(o=>o.name).join(" | "),r.isolated,"isolated junctions",gap.toFixed(1)+"° minimum bearing gap");
 }
}
