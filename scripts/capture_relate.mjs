// Build the actual Egress scenario with its bundled Relate WASM, then record
// successful parameterized Cypher calls. No network, UI changes or API key.
// Run from repository root; the output is temporary input for build_territory_dbs.py.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { RelateDb } from "../web/vendor/relate/relate.js";
const [TERRITORY, SCENARIO, OUTPUT] = process.argv.slice(2);
assert.ok(["paradise","villasimius","monterosso"].includes(TERRITORY),"Unknown territory");
assert.ok(SCENARIO && OUTPUT,"Usage: node scripts/capture_relate.mjs TERRITORY SCENARIO OUTPUT.json");
const elements = new Map(), noop = () => {};
const context = new Proxy({}, {get:(_, key) => key === "createRadialGradient" ? () => ({addColorStop:noop}) : noop});
function element() {
  return {style:{}, dataset:{}, children:[], clientWidth:0, clientHeight:0, textContent:"", innerHTML:"", hidden:false,
    classList:{toggle:noop, remove:noop, add:noop}, focus:noop, append:noop, setAttribute:noop, removeAttribute:noop, addEventListener:noop, querySelectorAll:()=>[], querySelector:element,
    getContext:()=>context, replaceChildren(...children){this.children=children}};
}
globalThis.document = {addEventListener:noop,title:"",querySelector(s){if(!elements.has(s)) elements.set(s,element());return elements.get(s)},querySelectorAll:()=>[],createElement:element};
globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
globalThis.matchMedia = () => ({matches:false});
globalThis.location = {hash:"", search:`?t=${TERRITORY}&scenario=${encodeURIComponent(SCENARIO)}`, pathname:"/"};
globalThis.sessionStorage = {removeItem:noop};
globalThis.addEventListener = noop;
globalThis.dispatchEvent = noop;
globalThis.requestAnimationFrame = (fn) => { queueMicrotask(fn); return 1; };
globalThis.fetch = async (input) => {
  const name = input instanceof URL ? input.pathname : 'web/'+input.slice(2);
  if (Object.hasOwn(overrides, name.slice(4))) return Response.json(overrides[name.slice(4)]);
  try { return new Response(await readFile(name), {headers: {'Content-Type': name.endsWith('.wasm') ? 'application/wasm' : 'application/json'}}); }
  catch { return new Response("not found", {status: 404}); }
};
const read = async (f) => JSON.parse(await readFile(`web/data/territories/${TERRITORY}/${f}`));
const manifest = await read("manifest.json"), graph = await read(manifest.files.roads), scenarios = await read(manifest.files.scenarios);
const overrides = {};
assert.ok(scenarios.some(s=>s.id===SCENARIO),"Unknown scenario for this territory");

const journal=[];
const original=RelateDb.prototype.execute;
let recording=true;
RelateDb.prototype.execute=function(query,params){
  const wire=original.call(this,query,params);
  if(recording){
    const envelope=JSON.parse(wire);
    if(envelope.error)throw Error(envelope.error);
    // Keep every successful statement rather than attempting to classify writes.
    journal.push({query,params:params==null?null:JSON.parse(params)});
  }
  return wire;
};
try{
  const {start}=await import(pathToFileURL(process.cwd()+"/web/app.js"));
  const runtime=await start();
  assert.ok(runtime,"Egress failed to start");
  assert.equal(elements.get("#status").textContent,"Ready");
  assert.equal(runtime.territory,TERRITORY);
  assert.equal(runtime.scenario(),SCENARIO);
  recording=false;
  const queries=[
  [
    "node_count",
    "MATCH (n) RETURN count(n) AS n"
  ],
  [
    "relationship_count",
    "MATCH ()-[r]->() RETURN count(r) AS n"
  ],
  [
    "dataset",
    "MATCH (d:Dataset) RETURN d.territory_id AS territory,d.version AS version ORDER BY territory"
  ],
  [
    "junctions",
    "MATCH (j:Junction) RETURN j.i AS i,j.id AS id,j.lat AS lat,j.lon AS lon,j.risk AS risk,j.blocked AS blocked,coalesce(j.isolated,false) AS isolated ORDER BY i"
  ],
  [
    "roads",
    "MATCH (a:Junction)-[r:ROAD]->(b:Junction) RETURN r.k AS k,r.stable_id AS id,a.i AS u,b.i AS v,r.length AS length,r.time AS time,r.highway AS highway,r.name AS name,r.blocked AS blocked ORDER BY k"
  ],
  [
    "assets",
    "MATCH (a:Asset) RETURN a.id AS id,a.kind AS kind,a.name AS name,a.building AS building,a.service AS service,a.source_id AS source,a.isolated AS isolated,a.response_lost AS response_lost ORDER BY id"
  ],
  [
    "access",
    "MATCH (a:Asset)-[r:ACCESSES]->(j:Junction) RETURN a.id AS asset,j.i AS i,r.metres AS metres,r.method AS method,r.confidence AS confidence ORDER BY asset,i"
  ],
  [
    "census",
    "MATCH (z:CensusBlock) RETURN z.id AS id,z.population AS population,z.reference_year AS year,z.source_id AS source ORDER BY id"
  ],
  [
    "contains",
    "MATCH (z:CensusBlock)-[:CONTAINS]->(j:Junction) RETURN z.id AS zone,j.i AS i ORDER BY zone,i"
  ],
  [
    "contains_assets",
    "MATCH (z:CensusBlock)-[:CONTAINS_ASSET]->(a:Asset) RETURN z.id AS zone,a.id AS asset ORDER BY zone,asset"
  ],
  [
    "exits",
    "MATCH (e:Exit)-[:AT]->(j:Junction) RETURN e.name AS name,e.side AS side,j.i AS i ORDER BY i,name,side"
  ],
  [
    "hazards",
    "MATCH (h:Hazard) RETURN h.id AS id,h.kind AS kind,h.label AS label,h.scenario_id AS scenario,h.shape AS shape,h.geom AS geometry,h.ks AS segments ORDER BY id"
  ],
  [
    "affected",
    "MATCH (h:Hazard)-[r:AFFECTS]->(j:Junction) RETURN h.id AS hazard,j.i AS i,r.core AS core,r.w AS risk ORDER BY hazard,i"
  ],
  [
    "blocked_segments",
    "MATCH (h:Hazard)-[:BLOCKS]->(s:ClosureSegment)-[:FROM]->(a:Junction),(s)-[:TO]->(b:Junction) RETURN h.id AS hazard,s.k AS k,s.stable_id AS segment,a.i AS u,b.i AS v ORDER BY hazard,k"
  ],
  [
    "route",
    "MATCH (r:Route)-[s:STEP]->(j:Junction) RETURN s.n AS n,j.i AS i,r.time AS time,r.length AS length ORDER BY n"
  ],
  [
    "sources",
    "MATCH (d:Dataset)-[:USES]->(s:Source) RETURN s.id AS id,s.license AS license,s.attribution AS attribution,s.usage AS usage,s.redistributable AS redistributable ORDER BY id"
  ],
  [
    "asset_sources",
    "MATCH (a:Asset)-[:FROM_SOURCE]->(s:Source) RETURN a.id AS id,s.id AS source ORDER BY id,source"
  ],
  [
    "census_sources",
    "MATCH (z:CensusBlock)-[:FROM_SOURCE]->(s:Source) RETURN z.id AS id,s.id AS source ORDER BY id,source"
  ],
  [
    "hazard_sources",
    "MATCH (h:Hazard)-[:FROM_SOURCE]->(s:Source) RETURN h.id AS id,s.id AS source ORDER BY id,source"
  ],
  [
    "context_metrics",
    "MATCH (d:Dataset)-[:HAS_METRIC]->(m:ContextMetric)-[:FROM_SOURCE]->(s:Source) RETURN m.id AS id,m.value AS value,m.unit AS unit,m.period AS period,s.id AS source ORDER BY id,source"
  ],
  [
    "context_layers",
    "MATCH (d:Dataset)-[:HAS_LAYER]->(l:ContextLayer) RETURN l.id AS id,l.source_id AS source,l.polygons AS polygons ORDER BY id"
  ],
  [
    "transport_nodes",
    "MATCH (t:TransportNode) RETURN t.id AS id,t.mode AS mode,t.kind AS kind,t.name AS name,t.road_links AS road_links,t.status AS status ORDER BY id"
  ],
  [
    "transport_access",
    "MATCH (t:TransportNode)-[r:ROAD_ACCESS]->(j:Junction) RETURN t.id AS id,j.i AS i,r.metres AS metres ORDER BY id,i"
  ],
  [
    "rail_edges",
    "MATCH (a:RailNode)-[r:RAIL]->(b:RailNode) RETURN r.k AS k,a.i AS u,b.i AS v,r.length AS length,r.tunnel AS tunnel,r.auxiliary AS auxiliary ORDER BY k"
  ],
  [
    "transport_sources",
    "MATCH (t:TransportNode)-[:FROM_SOURCE]->(s:Source) RETURN t.id AS id,s.id AS source ORDER BY id"
  ],
  [
    "gaps",
    "MATCH (d:Dataset)-[:HAS_GAP]->(g:DataGap) RETURN g.item AS item,g.capability AS capability,g.reason AS reason ORDER BY item,capability,reason"
  ]
];
  const verification=queries.map(([name,query])=>({name,query,expected:__egress.q(query)}));
  const result={format:1,territory:TERRITORY,scenario:SCENARIO,dataset_version:manifest.datasetVersion,
    graph_counts:{junctions:graph.nodes.length,segments:graph.edges.length,exits:graph.exits.length},
    impact:__egress.scenarioInformation(),journal,verification};
  await writeFile(OUTPUT,JSON.stringify(result),{encoding:"utf8",flag:"wx"});
  console.log(TERRITORY,SCENARIO,manifest.datasetVersion,journal.length+" Cypher statements",verification.length+" parity queries");
}finally{
  RelateDb.prototype.execute=original;
}
