// Run from repository root: node tests/routing.cjs
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root=path.resolve(__dirname,"..");
const app=fs.readFileSync(path.join(root,"web/app.js"),"utf8");
const catalog=JSON.parse(fs.readFileSync(path.join(root,"web/data/catalog.json"),"utf8"));
// Exercise the actual browser functions without DOM/WASM; not a substitute for integration testing.
function make(g) {
  const code=app.slice(app.indexOf("class Heap"),app.indexOf("function updateImpact()"));
  return new Function("g",`
    const N=g.nodes.length,E=g.edges.length;
    const eu=Int32Array.from(g.edges,e=>e[0]),ev=Int32Array.from(g.edges,e=>e[1]);
    const etime=Float64Array.from(g.edges,e=>e[2]/e[3]),elen=Float64Array.from(g.edges,e=>e[2]);
    const risk=new Float32Array(N),blk=new Uint8Array(N),closed=new Uint8Array(E);
    const exits=g.exits.map(e=>({i:e[0]}));
    function csr(ids){const start=new Int32Array(N+1),edge=new Int32Array(E);
      for(const i of ids)start[i+1]++;
      for(let i=0;i<N;i++)start[i+1]+=start[i];
      const fill=start.slice(0,N);for(let k=0;k<E;k++)edge[fill[ids[k]]++]=k;
      return [start,edge];}
    const [outStart,outEdge]=csr(eu),[inStart,inEdge]=csr(ev);
    ${code}
    return {dijkstra,reachExits,summarize,risk,blk,closed,exits,N,E};
  `)(g);
}
const g={nodes:[0,1,2,3,4],edges:[[0,1,1,1],[1,2,1,1],[0,2,5,1],[3,0,1,1],[2,4,1,1]],exits:[[2]]};
let m=make(g);
assert.deepEqual([...m.reachExits(false)],[1,1,1,1,0],"directed exit reachability");
assert.equal(m.summarize(m.dijkstra(0),2,0).time,2);
m.closed[1]=1;
assert.equal(m.summarize(m.dijkstra(0),2,0).time,5,"detour around closure");
m.closed[2]=1;
assert.equal(m.summarize(m.dijkstra(0),2,0).reachable,false,"no route through closure");
assert.deepEqual([...m.reachExits(true)],[0,0,1,0,0]);
m.closed.fill(0);m.blk[2]=1;
assert.deepEqual([...m.reachExits(true)],[0,0,0,0,0],"blocked exit is excluded");
assert.equal(m.summarize(m.dijkstra(2),2,2).reachable,false,"blocked start excluded");
m.blk.fill(0);m.risk[1]=5;
assert.equal(m.summarize(m.dijkstra(0),2,0).time,5,"risk-weighted detour");
for(const t of catalog.territories){
const manifest=JSON.parse(fs.readFileSync(path.join(root,"web/data",t.manifest),"utf8"));
const graph=JSON.parse(fs.readFileSync(path.join(root,"web/data",path.dirname(t.manifest),manifest.files.roads),"utf8"));
m=make(graph);
const baseline=m.reachExits(false);
const starts=[0,Math.floor(m.N/4),Math.floor(m.N/2),m.N-1,...m.exits.map(e=>e.i)];
function check(){const reach=m.reachExits(true);
  for(const i of starts){const r=m.dijkstra(i);assert.equal(Boolean(reach[i]),m.exits.some(e=>Number.isFinite(r.dist[e.i])),"reachability matches Dijkstra at node "+i);}
  for(let i=0;i<m.N;i++)assert.ok(reach[i]<=baseline[i],"closures cannot create connectivity");
  return reach.reduce((a,b)=>a+b,0);
}
const before=check();
for(let k=0;k<m.E;k+=7)m.closed[k]=1;
const after=check();
m.closed.fill(0);
assert.equal(check(),before,"restoring closures restores connectivity");
console.log("Routing tests passed ["+t.id+"]. "+m.N+" nodes, "+m.E+" directed edges, "+before+" baseline-reachable, "+after+" reachable with deterministic test closures.");
}
