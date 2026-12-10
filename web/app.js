import { graphSiteLabel, graphNodeKey, buildTerritoryGraph, relaxTerritoryGraph } from "./territory-graph.js";
import {nearestGraphNode} from "./road-projection.js";
import {ROUTE_COLORS,buildRoadDisplay,roadStrokeStyle} from "./route-render.js";
import init, { RelateDb } from "./vendor/relate/relate.js";
import { toXY, fromXY, setProjection, initBasemap, syncBasemap, setBasemapOpacity, basemapScreen } from "./basemap.js";
import { initAgent } from "./agent.js";
import { initResilienceUi, renderEvidence } from "./resilience-ui.js";
import { MODE_LABEL, MODE_ORDER, KIND_LABEL, STATUS_LABEL, TRANSPORT_NOTICE, prepareRail, evaluateTransport, summarizeTransport, exposedMetres, segmentsIntersect, inPolygon, findRailAlternative, chooseRoadOptions, railRoadDependency, LOCAL_ACCESS_M } from "./transport.js";
import { SITE_TARGETS, METRICS, hasRole, isService, lostSiteIds, evidenceReader, blockerQueries, aggregateRecovery, sharedRoadDependencies, verifyRouteDependencies } from "./dependencies.js";
import * as RI from "./resilience.js";
import * as ledger from "./resilience-store.js";
import { createDesktopWorkspace } from "./desktop-workspace.js";
import { rankExitAccess } from "./exit-access.js";
import { installMapPinch, pinchCamera } from "./map-pinch.js";
import * as SH from "./secondary-hazards.js";
const sortedIds = RI.sortedIds;

const $ = (s) => document.querySelector(s);
let workspace=null;
const centralView=()=>workspace?.active()?workspace.central():$("main").dataset.view;
const panelVisible=side=>workspace?.active()?workspace.shown(side):$("main").dataset.view===side;
// Closures are hard exclusions. Risk is a heuristic travel-cost multiplier, not a safety certification.
let db, g, N, E;
let X, Y, eu, ev, etime, elen, ename, hwIdx;
let outStart, outEdge, inStart, inEdge, normalReach, currentReach, isolated;
let impact = null, territorialCounts = {}, censusExposure = null;
let assets = [], census = [], normalResponse, currentResponse;
let serviceTargets = {}, normalServices = {}, currentServices = {};
// One territory per page load: the catalog and manifest decide which files are read (see docs/design/ARCHITECTURE.md).
const DATA_FILE = /^[a-z0-9_.-]+\.json$/;
const requestedTerritory = new URLSearchParams(location.search).get("t");
let territory = null, SCENARIOS = [], catalog = null, sourcesList = [], contextData = { metrics: [], layers: [], notAcquired: [] };
const fetchJson = async (url, optional = false) => {
  const response = await fetch(url);
  if (!response.ok) { if (optional) return null; throw new Error(`${url}: HTTP ${response.status}`); }
  return response.json();
};
const censusStats = "MATCH (b:CensusBlock)-[:CONTAINS]->(j:Junction) WHERE j.isolated = true WITH DISTINCT b RETURN count(b) AS zones, coalesce(sum(b.population), 0) AS population_in_affected_zones, max(b.reference_year) AS reference_year";
const assetStats = "MATCH (a:Asset) RETURN a.kind AS category, count(a) AS mapped, sum(CASE WHEN a.isolated THEN 1 ELSE 0 END) AS newly_isolated, sum(CASE WHEN a.response_lost THEN 1 ELSE 0 END) AS lost_responder_access ORDER BY category";
let segU, segV, segEdges, edgeSeg;
let transport = null, railModel = null, transportEval = null, lastRoad = null, exposureRoute = null, railAlternative = null, hadRailCut = false;
export const PLATFORM_NOTICE = "Egress is a territorial resilience and dependency analysis platform. Its simulations are intended for exploratory analysis and hypothetical scenario assessment, not for operational emergency response or real-world evacuation decisions.";
// Stable directed segment id: OSM way id plus the OSM ids of its end nodes. Edge indexes (k) only mean something inside one dataset version.
const segmentId = (k) => `w${g.edgeWayIds?.[k] ?? 0}:${g.nodes[g.edges[k][0]][0]}>${g.nodes[g.edges[k][1]][0]}`;
let risk, blk, closed;
let exits = [], hazards = [];
let origin = -1, dest = -1, tool = null;
let route = null, ranked = [], baseline = null, why = "";
let roadOptions = [], selectedRouteOption = null;
let view = { s: 1, ox: 0, oy: 0 };
let studyBounds;
let hazSeq = 0, scenarioRevision = 0, hazardEpoch = 0;
const HW_W = { motorway: 3, trunk: 3, primary: 2.6, secondary: 2.2, tertiary: 1.8, unclassified: 1.1, residential: 1, service: .6 };

const setStatus = (t) => ($("#status").textContent = t);
const setProgress = (f) => { const b = $("#loadBar"); if (b) { b.value = Math.round(f * 100); b.setAttribute("aria-valuenow", b.value); } };
const log = (qs) => { $("#qlog").textContent = qs.replace(/\s+/g, " ").slice(0, 220); };

function q(query, params) {
  const r = JSON.parse(db.execute(query, params ? JSON.stringify(params) : null));
  if (r.error) throw new Error(r.error + "\n" + query);
  log(query);
  return r.rows;
}

const readEvidence = evidenceReader(q);

/* ---------- load graph into Relate ---------- */
async function boot() {
  resilience.job?.abort(); hazardEpoch++;
  await serializeResilience(() => {});
  wipeResilience(); resilience.runs = new Map(); resilience.order = [];
  setStatus("Preparing the analysis engine…");
  setProgress(0.02);
  await init({ module_or_path: "./vendor/relate/relate_bg.wasm" });
  db = new RelateDb();
  setProgress(0.08);
  catalog = await fetchJson("./data/catalog.json");
  const entry = catalog.territories.find((t) => t.id === requestedTerritory) ?? catalog.territories.find((t) => t.id === catalog.default) ?? catalog.territories[0];
  const manifest = await fetchJson("./data/" + entry.manifest);
  if (manifest.schemaVersion !== 1 || manifest.territoryId !== entry.id || !Object.values(manifest.files).every((f) => DATA_FILE.test(f))) throw new Error("Invalid territory manifest");
  territory = { ...manifest, base: "./data/" + entry.manifest.replace(/[^/]+$/, "") };
  document.title = `Egress · ${manifest.label}`;
  setProjection(manifest.projectionOrigin[0]);
  $("#studyName").textContent = `${manifest.label} · ${manifest.region} · ${manifest.country === "US" ? "USA" : manifest.country === "IT" ? "Italy" : manifest.country}`;
  $("#status").textContent = `Loading ${manifest.label}…`;
  setProgress(0.12);
  g = await fetchJson(territory.base + manifest.files.roads);
  setProgress(0.2);
  N = g.nodes.length; E = g.edges.length;
  nodeById = new Map(g.nodes.map(([id], i) => [id, i]));

  setStatus("Connecting roads and infrastructure…");
  await new Promise((r) => setTimeout(r, 20));
  const t0 = performance.now();
  const nodes = g.nodes.map((n, i) => ({ i, id: n[0], lat: n[1], lon: n[2] }));
  for (let k = 0; k < N; k += 2000) {
    q("UNWIND $r AS x CREATE (:Junction {i:x.i, id:x.id, lat:x.lat, lon:x.lon, risk:0.0, blocked:false})", { r: nodes.slice(k, k + 2000) });
    setProgress(0.2 + 0.2 * Math.min(1, (k + 2000) / N));
    await new Promise((r) => setTimeout(r));
  }
  q("CREATE INDEX junction_i IF NOT EXISTS FOR (j:Junction) ON (j.i)");
  q("CREATE INDEX closure_k IF NOT EXISTS FOR (s:ClosureSegment) ON (s.k)");
  const er = g.edges.map((e, k) => ({ k, u: e[0], v: e[1], len: e[2], time: e[2] / e[3], hw: g.highways[e[4]], name: g.names[e[5]] || "", way: g.edgeWayIds?.[k] ?? 0, sid: segmentId(k) }));
  for (let k = 0; k < E; k += 2000) {
    q("UNWIND $r AS x MATCH (a:Junction {i:x.u}), (b:Junction {i:x.v}) CREATE (a)-[:ROAD {k:x.k, stable_id:x.sid, way_id:x.way, highway:x.hw, name:x.name, length:x.len, time:x.time, blocked:false}]->(b)", { r: er.slice(k, k + 2000) });
    setProgress(0.4 + 0.4 * Math.min(1, (k + 2000) / E));
    await new Promise((r) => setTimeout(r));
  }
  const ex = g.exits.map((e) => ({ i: e[0], side: e[1], name: e[2] }));
  q("UNWIND $r AS x MATCH (j:Junction {i:x.i}) CREATE (:Exit {name:CASE WHEN x.name = '' THEN 'Unnamed road' ELSE x.name END, side:x.side})-[:AT]->(j)", { r: ex });
  exits = q("MATCH (e:Exit)-[:AT]->(j:Junction) RETURN coalesce(e.name, e.side) AS name, e.side AS side, j.i AS i");
  const ms = Math.round(performance.now() - t0);
  const nn = q("MATCH (j:Junction) RETURN count(j) AS n")[0].n, ne = q("MATCH ()-[r:ROAD]->() RETURN count(r) AS n")[0].n;
  $("#gstats").innerHTML = `${nn.toLocaleString()} junctions · ${ne.toLocaleString()} directed road segments · ${exits.length} exits<br>${esc(manifest.label)} · ${esc(manifest.region)} · dataset ${esc(manifest.datasetVersion)} · OpenStreetMap (ODbL)<br>${esc(dataNotes(manifest))}<br>Graph built in Relate in ${(ms / 1000).toFixed(1)} s, running entirely in your browser.`;

  setProgress(0.82); setStatus("Loading buildings, services and population…");
  prepareArrays();
  await Promise.all([loadAssets(), loadCensus()]);
  setProgress(0.92); setStatus("Loading scenarios and sources…");
  await loadScenarios();
  await loadProvenance();
  await loadTransport();
  setProgress(1);
  fit();
  draw();
  updateImpact();
  initExtras();
  $("#openScenarios").disabled = false;
  $("#mapLoading").hidden = true;
  setStatus("Ready");
}

// Explicit, queryable provenance and containment: Dataset -USES-> Source, records -FROM_SOURCE-> Source, zone -CONTAINS_ASSET-> asset.
async function loadProvenance() {
  sourcesList = (territory.files.sources && await fetchJson(territory.base + territory.files.sources, true)) || [];
  const cap = territory.capabilities;
  q("CREATE (:Dataset {territory_id:$t, version:$v, label:$l, population_year:$y, cap_roads:$c1, cap_assets:$c2, cap_population:$c3, cap_evacuation_zones:$c4, cap_historical_hazards:$c5, cap_tourism:$c6, cap_responders:$c7})",
    { t: territory.territoryId, v: territory.datasetVersion, l: territory.label, y: territory.populationReferenceYear ?? -1, c1: cap.roadRouting, c2: cap.assets, c3: cap.population, c4: cap.evacuationZones, c5: cap.historicalHazards, c6: cap.tourism, c7: cap.responders ?? "unavailable" });
  if (sourcesList.length) {
    q("UNWIND $rows AS s CREATE (:Source {id:s.id, title:s.title, publisher:s.publisher, url:s.url, license:s.license, license_url:s.licenseUrl, attribution:s.attribution, license_evidence:s.licenseEvidence, reference_period:s.referencePeriod, usage:s.usage, status:s.status, redistributable:s.redistributable})",
      { rows: sourcesList.map((x) => ({ id: x.id, title: x.title, publisher: x.publisher, url: x.url, license: x.license, licenseUrl: x.licenseUrl ?? "", attribution: x.attribution ?? "", licenseEvidence: x.licenseEvidence ?? "", referencePeriod: x.referencePeriod ?? "", usage: x.usage, status: x.status, redistributable: !!x.redistributable })) });
    q("CREATE INDEX source_id IF NOT EXISTS FOR (s:Source) ON (s.id)");
    q("MATCH (d:Dataset), (s:Source) CREATE (d)-[:USES]->(s)");
    q("MATCH (a:Asset), (s:Source) WHERE a.source_id = s.id CREATE (a)-[:FROM_SOURCE]->(s)");
    q("MATCH (b:CensusBlock), (s:Source) WHERE b.source_id = s.id CREATE (b)-[:FROM_SOURCE]->(s)");
  }
  await loadContext();
  const inZone = assets.filter((a) => a.zone).map((a) => ({ id: a.id, zone: a.zone }));
  for (let k = 0; k < inZone.length; k += 2000)
    q("UNWIND $rows AS x MATCH (b:CensusBlock {id:x.zone}), (a:Asset {id:x.id}) CREATE (b)-[:CONTAINS_ASSET]->(a)", { rows: inZone.slice(k, k + 2000) });
}

// Territory context (tourism, hazard aggregates, reference polygons) and explicit data gaps, queryable in Relate.
async function loadContext() {
  contextData = (territory.files.context && await fetchJson(territory.base + territory.files.context, true)) || { metrics: [], layers: [], notAcquired: [] };
  if (contextData.metrics.length) {
    for (let k = 0; k < contextData.metrics.length; k += 500)
      q("UNWIND $rows AS m MATCH (d:Dataset) CREATE (d)-[:HAS_METRIC]->(:ContextMetric {id:m.id, label:m.label, value:m.value, unit:m.unit, period:m.period, scope:m.scope, source_id:m.sourceId, derivation:m.derivation, caveat:m.caveat})",
        { rows: contextData.metrics.slice(k, k + 500).map((m) => ({ ...m, caveat: m.caveat ?? "" })) });
    q("MATCH (m:ContextMetric), (s:Source) WHERE m.source_id = s.id CREATE (m)-[:FROM_SOURCE]->(s)");
  }
  if (contextData.layers.length)
    q("UNWIND $rows AS l MATCH (d:Dataset) CREATE (d)-[:HAS_LAYER]->(:ContextLayer {id:l.id, label:l.label, kind:l.kind, source_id:l.sourceId, note:l.note, polygons:size(l.polygons)})",
      { rows: contextData.layers });
  if (contextData.notAcquired.length)
    q("UNWIND $rows AS g MATCH (d:Dataset) CREATE (d)-[:HAS_GAP]->(:DataGap {item:g.item, capability:g.capability, reason:g.reason})", { rows: contextData.notAcquired });
}

const SCENARIO_ICONS = { blank: "＋", "historically-inspired": "🔥", hypothetical: "🚧" };
const SCENARIO_LABELS = { blank: "Blank", "historically-inspired": "Historically inspired", hypothetical: "Hypothetical" };
async function loadScenarios() {
  const rows = (territory.files.scenarios && await fetchJson(territory.base + territory.files.scenarios, true)) || [];
  SCENARIOS = rows.map((sc) => ({
    icon: SCENARIO_ICONS[sc.type] ?? "◉", hazards: [], origin: null, ...sc,
    // Preserve the checksummed historical scenario snapshot and its exact footprint.
    // The existing illustrative closed zone represents flooding, not a generic closure.
    ...(territory.territoryId==="monterosso"&&sc.id==="flood-2011"?{
      hazards:(sc.hazards??[]).map(h=>h.kind==="zone"&&!h.secondary?{...h,kind:"flood"}:h)
    }:{})
  }));
}
const findScenario = (id) => SCENARIOS.find((sc) => sc.id === id || sc.aliases?.includes(id));
function dataNotes(manifest) {
  const missing = Object.entries(manifest.capabilities).filter(([, state]) => state !== "available").map(([name, state]) => `${name} ${state}`);
  return `Population: ${manifest.populationLabel ?? "not available"}.` + (missing.length ? ` Data status: ${missing.join(", ")}.` : "");
}
function showScenarioMeta(sc) {
  const el = $("#scenarioMeta");
  if (!sc) { el.textContent = ""; $("#impactScenarioMeta").textContent = ""; return; }
  const sources = (sc.sourceIds ?? []).map((id) => sourcesList.find((x) => x.id === id)?.title ?? id);
  el.innerHTML = `<b>${esc(sc.title)}</b> · ${esc(SCENARIO_LABELS[sc.type] ?? sc.type)}${sc.referenceDate ? ` · ${esc(sc.referenceDate)}` : ""}`
    + (sc.assumptions?.length ? `<br>Assumptions: ${sc.assumptions.map(esc).join("; ")}` : "")
    + (sources.length ? `<br>Sources: ${sources.map(esc).join("; ")}` : "");
  $("#impactScenarioMeta").innerHTML = el.innerHTML;
}

async function loadAssets() {
  const file = territory.files.assets && await fetchJson(territory.base + territory.files.assets, true);
  assets = file ? file.assets : [];
  if (assets.length) q("UNWIND $rows AS a CREATE (:Asset {id:a.id, kind:a.kind, name:a.name, lat:a.lat, lon:a.lon, building:a.building, service:a.service, source_id:a.sourceId, zone_id:a.zone, isolated:false, response_lost:false})", { rows: assets.map((asset) => ({ ...asset, service: isService(asset) })) });
  q("CREATE INDEX asset_id IF NOT EXISTS FOR (a:Asset) ON (a.id)");
  const links = assets.flatMap((asset) => asset.access.map((link) => ({ id: asset.id, ...link })));
  if (links.length) q("UNWIND $rows AS x MATCH (a:Asset {id:x.id}), (j:Junction {i:x.i}) CREATE (a)-[:ACCESSES {method:x.method, metres:x.metres, confidence:x.confidence}]->(j)", { rows: links });
  normalResponse = reachFromResponders(false);
  serviceTargets = Object.fromEntries(Object.entries(SITE_TARGETS).map(([category, roles]) =>
    [category, assets.filter((site) => hasRole(site, roles)).flatMap((site) => site.access)]));
  normalServices = serviceReach(null, null);
  for (const asset of assets) [asset.x, asset.y] = toXY(asset.lat, asset.lon);
}

async function loadCensus() {
  census = (territory.files.population && await fetchJson(territory.base + territory.files.population, true)) || [];
  const blocks = census.map(({ id, population, referenceYear, sourceId }) => ({ id, population, year: referenceYear, source: sourceId }));
  if (blocks.length) q("UNWIND $rows AS row CREATE (:CensusBlock {id:row.id, population:row.population, reference_year:row.year, source_id:row.source})", { rows: blocks });
  q("CREATE INDEX census_id IF NOT EXISTS FOR (b:CensusBlock) ON (b.id)");
  const links = census.flatMap(({ id, junctions }) => junctions.map((i) => ({ id, i })));
  for (let k = 0; k < links.length; k += 2000) {
    q("UNWIND $rows AS row MATCH (b:CensusBlock {id:row.id}), (j:Junction {i:row.i}) CREATE (b)-[:CONTAINS]->(j)", { rows: links.slice(k, k + 2000) });
  }
  for (const block of census) {
    block.paths = block.polygons.map((polygon) => polygon.map((ring) => ring.map(([lon, lat]) => toXY(lat, lon))));
  }
}

/* ---------- multimodal transport (rail, ports, airports, bus stations) ---------- */
// Mapped infrastructure only. Theoretical availability is never presented as an operating service.
async function loadTransport() {
  const file = territory.files.transport && await fetchJson(territory.base + territory.files.transport, true);
  transport = file ?? { nodes: [], rail: { nodes: [], edges: [], boundary: [] }, lines: [] };
  for (const node of transport.nodes) [node.x, node.y] = toXY(node.lat, node.lon);
  for (const line of transport.lines) line.xy = line.points.map(([lat, lon]) => toXY(lat, lon));
  railModel = prepareRail(transport.rail, toXY);
  if (!transport.nodes.length && !transport.rail.edges.length) return;
  const sourceId = transport.sourceId ?? "osm";
  if (transport.nodes.length) {
    q("UNWIND $rows AS x CREATE (:TransportNode {id:x.id, mode:x.mode, kind:x.kind, name:x.name, lat:x.lat, lon:x.lon, source_id:x.source, road_links:x.links, status:'not_evaluated', exposed:false, alternative:false, road_access:'not_evaluated', road_minutes:-1.0, rail_continues:'n/a'})",
      { rows: transport.nodes.map((n) => ({ id: n.id, mode: n.mode, kind: n.kind, name: n.name ?? "", lat: n.lat, lon: n.lon, source: sourceId, links: n.access.length })) });
    q("CREATE INDEX transport_id IF NOT EXISTS FOR (t:TransportNode) ON (t.id)");
    const links = transport.nodes.flatMap((n) => n.access.map((link) => ({ id: n.id, ...link })));
    if (links.length) q("UNWIND $rows AS x MATCH (t:TransportNode {id:x.id}), (j:Junction {i:x.i}) CREATE (t)-[:ROAD_ACCESS {method:x.method, metres:x.metres, confidence:x.confidence}]->(j)", { rows: links });
    q("MATCH (d:Dataset), (t:TransportNode) CREATE (d)-[:HAS_TRANSPORT]->(t)");
    q("MATCH (t:TransportNode), (s:Source) WHERE t.source_id = s.id CREATE (t)-[:FROM_SOURCE]->(s)");
    const mapped = transport.nodes.filter((n) => n.assetId).map((n) => ({ id: n.id, asset: n.assetId }));
    if (mapped.length) q("UNWIND $rows AS x MATCH (t:TransportNode {id:x.id}), (a:Asset {id:x.asset}) CREATE (t)-[:MAPPED_AS]->(a)", { rows: mapped });
  }
  if (transport.rail.edges.length) {
    q("UNWIND $rows AS x CREATE (:RailNode {i:x.i, id:x.id, lat:x.lat, lon:x.lon, boundary:x.b})", { rows: transport.rail.nodes.map(([id, lat, lon], i) => ({ i, id, lat, lon, b: railModel.bset.has(i) })) });
    q("CREATE INDEX rail_i IF NOT EXISTS FOR (r:RailNode) ON (r.i)");
    const edges = transport.rail.edges.map(([u, v, len, flags], k) => ({ k, u, v, len, tunnel: !!(flags & 1), bridge: !!(flags & 2), aux: !!(flags & 4) }));
    for (let k = 0; k < edges.length; k += 2000)
      q("UNWIND $rows AS x MATCH (a:RailNode {i:x.u}), (b:RailNode {i:x.v}) CREATE (a)-[:RAIL {k:x.k, length:x.len, tunnel:x.tunnel, bridge:x.bridge, auxiliary:x.aux, blocked:false}]->(b)", { rows: edges.slice(k, k + 2000) });
    const onRail = transport.nodes.filter((n) => n.rail).flatMap((n) => [n.rail.i, ...(n.rail.also ?? [])].map((i) => ({ id: n.id, i, metres: n.rail.metres, method: n.rail.method })));
    if (onRail.length) q("UNWIND $rows AS x MATCH (t:TransportNode {id:x.id}), (r:RailNode {i:x.i}) CREATE (t)-[:ON_RAIL {metres:x.metres, method:x.method}]->(r)", { rows: onRail });
  }
}

const hazardShapes = () => hazards.filter((h) => isAreaHazard(h.kind)).map((h) => {
  const [x, y] = toXY(h.lat, h.lon);
  return h.curve ? { id: h.id, poly: curveXY(h.curve).P } : { id: h.id, circle: { x, y, r: h.r } };
});

function refreshTransport() {
  transportEval = null; railAlternative = null;
  if (!transport || (!transport.nodes.length && !transport.rail.edges.length)) return;
  const road = lastRoad, finite = (r, i) => (r && Number.isFinite(r.dist[i]) ? r.tm[i] : null);
  transportEval = evaluateTransport({
    nodes: transport.nodes, rail: railModel, shapes: hazardShapes(), origin: origin >= 0 ? { x: X[origin], y: Y[origin] } : null,
    roadSeconds: (i) => finite(road?.r, i), baseSeconds: (i) => finite(road?.r0, i), blockedJunction: (i) => !!blk[i],
  });
  syncTransport();
  if(origin>=0&&railModel?.edges.length&&transport.nodes.some(n=>n.mode==="rail"&&n.rail&&n.access.length)){
    const roadXY=Array.from({length:N},(_,i)=>[X[i],Y[i]]);
    railAlternative=findRailAlternative({origin,destination:dest,roadExits:exits.map(e=>e.i),allowRoadExit:!route?.reachable,roadXY,
      roadBlocked:i=>!!blk[i],
      roadEdges:function*(u){for(let p=outStart[u];p<outStart[u+1];p++){const k=outEdge[p];if(!closed[k])yield {to:ev[k],length:elen[k],k};}},
      roadIncoming:function*(u){for(let p=inStart[u];p<inStart[u+1];p++){const k=inEdge[p];if(!closed[k])yield {to:eu[k],length:elen[k],k};}},
      nodes:transport.nodes,rail:railModel,blockedRail:transportEval.blockedEdges,shapes:hazardShapes()});
  }
}

function railDependency(){return railRoadDependency(railAlternative,roadOptions,k=>edgeSeg[k],k=>elen[k]);}
// Shared dependencies between the displayed road routes and the road legs of the road–rail option (R07). Proven = same modeled physical segment.
let depNativeCache={key:null,native:null};
function routeDependencyInfo({verify=false,fresh=false}={}){
  if(!roadOptions.length)return null;
  const routes=roadOptions.map((r,i)=>({id:"road-"+(i+1),ks:r.ks,nodes:r.nodes}));
  const analysis=sharedRoadDependencies({routes,rail:railAlternative,segmentOf:k=>{const way=g.edgeWayIds?.[k]??0;return way?`${way}:${Math.min(eu[k],ev[k])}~${Math.max(eu[k],ev[k])}`:`arc:${k}`;},lengthOf:k=>elen[k],wayOf:k=>g.edgeWayIds?.[k]??0,nameOf:k=>ename[k]||"",stableOf:segmentId});
  if(verify){
    // The native check is the costly part (it scans the road graph); the result depends only on the routes and the hazards, so reuse it until either changes.
    const key=hazardEpoch+"|"+routes.map(r=>r.ks.join(",")).join(";")+"|"+(railAlternative?.steps??[]).map(s=>s.k??"t").join(",");
    if(fresh||depNativeCache.key!==key)depNativeCache={key,native:verifyRouteDependencies(readEvidence,analysis,routes,k=>({u:eu[k],v:ev[k]}))};
    analysis.native=depNativeCache.native;
  }
  return analysis;
}
const ROUTE_NAME=id=>id==="rail"?"Rail option":"Route "+id.slice(-1);
function sharedDepsHtml(dep){
  const lines=[];
  for(const p of dep.pairs){
    if(p.segments.length){
      const names=[...new Set(p.segments.map(s=>s.name).filter(Boolean))].slice(0,3).join(", ");
      lines.push('<p><strong>Modeled overlap</strong> · '+ROUTE_NAME(p.a)+' and '+ROUTE_NAME(p.b)+' use the same '+p.segments.length+' modeled segment'+(p.segments.length>1?'s':'')+' ('+p.shared_m+' m'+(p.later_m?', '+p.later_m+' m after the local access':', all within the initial access')+')'+(names?' · '+esc(names):'')+'</p>');
    }
  }
  for(const w of dep.rail?.with??[]){
    const n=w.access.segments.length+w.later.segments.length;
    if(n)lines.push('<p><strong>Modeled overlap</strong> · '+ROUTE_NAME(w.route)+' and the rail option share '+n+' modeled road segment'+(n>1?'s':'')+' ('+(w.access.shared_m+w.later.shared_m)+' m'+(w.access.segments.length?', including the road access to the station':'')+'). Rail is a continuation of this road access, not a separate corridor.</p>');
  }
  for(const h of dep.hypotheses)for(const w of h.same_road_other_stretch.slice(0,2))lines.push('<p><strong>Hypothesis, not proven</strong> · '+ROUTE_NAME(h.a)+' and '+ROUTE_NAME(h.b)+' both use '+esc(w.name||"the same mapped road")+' on different stretches. They share no modeled segment; a common dependency is possible but not shown.</p>');
  if(!lines.length)lines.push('<p>'+esc(dep.summary.statement)+'</p>');
  const overlaps=(dep.rail?.with??[]).map(w=>({a:ROUTE_NAME(w.route),b:"Rail option",m:w.access.shared_m+w.later.shared_m})).concat(dep.pairs.map(p=>({a:ROUTE_NAME(p.a),b:ROUTE_NAME(p.b),m:p.shared_m}))).filter(x=>x.m>0);
  const top=overlaps.sort((a,b)=>b.m-a.m)[0];
  const diagram=top?'<div class="dependency-finding"><h3>Shared infrastructure</h3><svg viewBox="0 0 320 116" role="img" aria-label="'+esc(top.a)+' and '+esc(top.b)+' share '+top.m+' metres of modeled road"><rect x="7" y="5" width="145" height="32" rx="8" class="dep-option dep-road"/><rect x="168" y="5" width="145" height="32" rx="8" class="dep-option dep-other"/><text x="79" y="25">'+esc(top.a)+'</text><text x="240" y="25">'+esc(top.b)+'</text><path d="M79 37 V50 H160 M240 37 V50 H160 V64" class="dep-link"/><rect x="74" y="64" width="172" height="46" rx="8" class="dep-common"/><text x="160" y="83">Shared road segments</text><text x="160" y="101" class="dep-distance">'+top.m.toLocaleString()+' m</text></svg><p>These alternatives rely on common mapped road segments; they are not fully independent.</p><small class="muted">Relationship schematic, not a continuous route.</small></div>':"";
  return diagram+'<details class="shared-deps" id="sharedDeps"><summary>Shared dependencies</summary>'+lines.join("")+
    '<div class="deps-native" aria-live="polite"><p class="muted small">Open to check this against the Relate graph.</p></div>'+
    '<p class="muted small">Not inferred: '+dep.not_inferred.map(esc).join("; ")+'.</p></details>';
}
let sharedDepsOpen=false;
function nativeDepsHtml(v){
  const bad=v.checks.filter(c=>!c.ok).length;
  return '<p class="'+(v.verified?'':'bad')+'"><strong>'+(v.verified?'Verified in Relate':'Not verified in Relate')+'</strong> · '+v.queries.length+' native queries over the road graph'+(v.verified?'; the displayed overlap matches the native graph':'; native verification failed or disagreed; treat the list above as unconfirmed')+'.</p>'+
    (v.verified&&v.shared_hazards.length?'<p><strong>Same hazard exposure</strong> (modeled influence, not closure): '+v.shared_hazards.slice(0,3).map(h=>esc(ROUTE_NAME(h.a)+' and '+ROUTE_NAME(h.b)+' both pass '+h.a_junctions+' and '+h.b_junctions+' junctions affected by '+h.label)).join('; ')+'.</p>':v.verified?'<p class="muted small">No shared modeled hazard exposure found among the displayed road corridors.</p>':'<p class="muted small">Hazard exposure not confirmed.</p>');
}
function wireSharedDeps(){
  const d=$("#sharedDeps");if(!d)return;
  const fill=()=>{const box=d.querySelector(".deps-native"),v=routeDependencyInfo({verify:true})?.native;if(box&&v)box.innerHTML=nativeDepsHtml(v);};
  d.ontoggle=()=>{sharedDepsOpen=!!d.open;if(d.open)fill();};
  if(sharedDepsOpen){d.open=true;fill();}
}
function railSummary(){
  if(!railAlternative)return null;
  const {steps,...summary}=railAlternative;
  return {...summary,...railDependency(),road_segments:steps.filter(s=>s.mode==="road").length,rail_segments:steps.filter(s=>s.mode==="rail").length,
    evidence:"Mapped ROAD, ROAD_ACCESS, ON_RAIL and RAIL relationships; station transfers are geometric approximations. No operating service inferred."};
}

// Writes the evaluation into Relate so the same state can be queried in Cypher (and survives into the persistent databases).
function syncTransport() {
  const ev = transportEval;
  if (transport.nodes.length) {
    q("UNWIND $rows AS x MATCH (t:TransportNode {id:x.id}) SET t.status = x.status, t.exposed = x.exposed, t.alternative = x.alt, t.road_access = x.road, t.road_minutes = x.min, t.rail_continues = x.rail",
      { rows: ev.nodes.map((n) => ({ id: n.id, status: n.status, exposed: n.exposed_by.length > 0, alt: n.alternative, road: n.road, min: n.road_minutes ?? -1.0, rail: n.rail ? (n.rail.continues ? "yes" : n.rail.on_through_line ? "no" : "not-on-through-line") : "n/a" })) });
  }
  q("MATCH (h:Hazard)-[e:EXPOSES]->(:TransportNode) DELETE e");
  q("MATCH (h:Hazard)-[e:INTERRUPTS]->(:RailNode) DELETE e");
  const exposes = ev.nodes.flatMap((n) => n.exposed_by.map((h) => ({ h, t: n.id })));
  if (exposes.length) q("UNWIND $rows AS x MATCH (h:Hazard {id:x.h}), (t:TransportNode {id:x.t}) CREATE (h)-[:EXPOSES]->(t)", { rows: exposes });
  if (transport.rail.edges.length && (hadRailCut || ev.hazardEdges.size)) {
    q("MATCH ()-[r:RAIL]->() WHERE r.blocked = true SET r.blocked = false");
    const ks = [...ev.hazardEdges.values()].flat();
    if (ks.length) q("MATCH ()-[r:RAIL]->() WHERE r.k IN $ks SET r.blocked = true", { ks });
    const cuts = [...ev.hazardEdges].flatMap(([h, list]) => [...new Set(list.flatMap((k) => [transport.rail.edges[k][0], transport.rail.edges[k][1]]))].map((i) => ({ h, i })));
    if (cuts.length) q("UNWIND $rows AS x MATCH (h:Hazard {id:x.h}), (r:RailNode {i:x.i}) CREATE (h)-[:INTERRUPTS]->(r)", { rows: cuts });
    hadRailCut = ev.hazardEdges.size > 0;
  }
}

const NODE_ORDER = { possible: 0, line_clear_no_road: 1, not_evaluated: 2, no_through_line: 3, interrupted: 4, exposed: 5 };
const transportName = (n) => n.name || `Unnamed ${(KIND_LABEL[n.kind] ?? n.kind).toLowerCase()}`;
function transportInformation() {
  const base = { notice: TRANSPORT_NOTICE, source: transport?.source ?? null, capability: territory.capabilities.transport ?? "unavailable" };
  if (!transportEval) return { ...base, available: false, summary: "No rail, port, airport, heliport or bus-station data are mapped for this territory snapshot." };
  const hasPosition = origin >= 0, ev = transportEval;
  const items = ev.nodes.map((n) => ({ ...n, name: transportName(n), label: KIND_LABEL[n.kind] ?? n.kind, status_text: STATUS_LABEL[n.status] }))
    .sort((a, b) => NODE_ORDER[a.status] - NODE_ORDER[b.status] || (a.road_minutes ?? Infinity) - (b.road_minutes ?? Infinity) || (a.straight_line_m ?? Infinity) - (b.straight_line_m ?? Infinity) || a.name.localeCompare(b.name));
  const railKm = +(transport.rail.edges.filter((e) => !(e[3] & 4)).reduce((a, e) => a + e[2], 0) / 1000).toFixed(1);
  const cutEdges = ev.blockedEdges ? ev.blockedEdges.reduce((a, b) => a + b, 0) : 0;
  const cutTunnel = ev.blockedEdges ? transport.rail.edges.filter((e, k) => ev.blockedEdges[k] && (e[3] & 1)).length : 0;
  const roadExits = hasPosition ? ranked.filter((e) => e.reachable).length : null;
  const alt = items.filter((n) => n.status === "possible"), lineClear = items.filter((n) => n.status === "line_clear_no_road");
  return {
    ...base, available: true, position_set: hasPosition, summary_by_mode: summarizeTransport(ev, hasPosition),
    rail: { mapped_through_line_km: railKm, edges_cut_by_modeled_hazards: cutEdges, cut_edges_mapped_as_tunnel: cutTunnel, hazards_cutting_line: [...ev.hazardEdges.keys()],
      note: "Cut edges are rail segments that intersect a modeled fire, flood or closed-area shape. A tunnel is not assumed to be protected." },
    road_exits_reachable: roadExits,
    alternatives_to_road: !hasPosition ? null : {
      applies: roadExits === 0 || (baselineExitCount > 0 && roadExits < baselineExitCount),
      with_road_access: alt.slice(0, 8).map((n) => ({ id: n.id, name: n.name, kind: n.label, mode: n.mode, minutes_by_road: n.road_minutes })),
      unaffected_without_modeled_road_access: lineClear.slice(0, 8).map((n) => ({ id: n.id, name: n.name, kind: n.label, mode: n.mode, straight_line_m: n.straight_line_m })),
      meaning: "Theoretical candidates: not inside a modeled hazard area, rail line continuous to the study-area boundary, road access found where stated. Service operation is unknown.",
    },
    rail_alternative:railSummary(),
    other_modes_note:"Ports, airports and bus stations are access candidates only; no onward service network is verified.",
    items, total_items: items.length,
  };
}

// Display-only analysis for the Map: when no route avoids the modeled hazards, find the path that crosses the least hazard.
// The simulation itself (blocking, reachability, exits, impact) is unchanged.
// Cost = travel seconds + EXPOSURE_WEIGHT * (exposed_m + closed_m). That sum is the FULL length of each blocked or closed segment, so the
// search weighs lengths (not the number of segments) but does not weigh only the part inside a shape; the split below is for reporting.
// For each affected directed segment three lengths are kept apart:
//   exposed_m  geometric length of the chord that lies inside a modeled area hazard shape (exact clipping, boundary counts as inside)
//   closed_m   the rest of each blocked or closed segment, outside every shape (all of it for a closed road with no shape over it)
//   involved_m full length of every affected segment on the path (what the old code reported as "exposed")
const EXPOSURE_WEIGHT = 1000; // seconds per metre: exposure dominates travel time on any realistic study area
function segmentExposure(k, shapes) {
  const u = eu[k], v = ev[k], blocked = !!(blk[u] || blk[v] || closed[k]);
  if (!blocked) return { exposed: 0, closed: 0, involved: 0 };
  const geo = shapes.length ? Math.min(elen[k], exposedMetres(shapes, [X[u], Y[u]], [X[v], Y[v]])) : 0;
  return { exposed: geo, closed: Math.max(0, elen[k] - geo), involved: elen[k] };
}
function leastExposurePath(src, target) {
  if (src < 0) return null;
  const shapes = hazardShapes(), cache = new Map();
  const seg = (k) => { let s = cache.get(k); if (!s) cache.set(k, (s = segmentExposure(k, shapes))); return s; };
  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  dist[src] = 0; const h = new Heap(); h.push(0, src);
  while (h.size) {
    const [d, u] = h.pop(); if (d > dist[u]) continue;
    for (let p = outStart[u]; p < outStart[u + 1]; p++) {
      const k = outEdge[p], v = ev[k], s = seg(k), c = d + etime[k] + EXPOSURE_WEIGHT * (s.exposed + s.closed);
      if (c < dist[v]) { dist[v] = c; prev[v] = k; h.push(c, v); }
    }
  }
  const candidates = target >= 0 ? [{ i: target, name: "Destination" }] : exits;
  let best = null;
  for (const e of candidates) if (Number.isFinite(dist[e.i]) && (!best || dist[e.i] < dist[best.i])) best = e;
  if (!best) return null;
  const ks = []; for (let v = best.i; prev[v] >= 0; v = eu[prev[v]]) ks.push(prev[v]);
  ks.reverse();
  const nodes = [src, ...ks.map((k) => ev[k])], exposed = ks.filter((k) => seg(k).involved > 0);
  let exposedM = 0, closedM = 0, involvedM = 0;
  for (const k of exposed) { const s = seg(k); exposedM += s.exposed; closedM += s.closed; involvedM += s.involved; }
  const len = ks.reduce((x, k) => x + elen[k], 0);
  return { exit: best.name, side: best.side, t: best.i, ks, nodes, exposed: new Set(exposed), length_m: Math.round(len),
    exposed_m: Math.round(exposedM), closed_m: Math.round(closedM), involved_m: Math.round(involvedM), exposed_segments: exposed.length,
    target: target >= 0 ? "destination" : "exits", time: ks.reduce((x, k) => x + etime[k], 0) };
}

// Four explicit states for the route: unaffected, rerouted (alternative), exposed-only (no hazard-free path) and no path at all.
function routeAssessment() {
  if (origin < 0) return { state: "no_position" };
  const inside = !!blk[origin];
  if (route?.reachable) {
    const same = baseline?.reachable && baseline.nodes.join() === route.nodes.join();
    return { state: hazards.length && !same ? "alternative" : "unaffected", origin_in_hazard: inside,smoke_exposure:route.nodes.some(i=>risk[i]>0), rail_alternative:railSummary() };
  }
  if (railAlternative) return {state:"rail_alternative",origin_in_hazard:inside,target:dest>=0?"destination":"exits",rail_alternative:railSummary()};
  if (exposureRoute) return { state: "exposed_only", origin_in_hazard: inside, exposed_m: exposureRoute.exposed_m, length_m: exposureRoute.length_m, closed_m: exposureRoute.closed_m, involved_m: exposureRoute.involved_m, exposed_segments: exposureRoute.exposed_segments, exit: exposureRoute.exit, target: exposureRoute.target };
  return { state: "no_path", origin_in_hazard: inside, target: dest >= 0 ? "destination" : "exits" };
}
// "No route to the selected destination" and "no route to any model exit" are different statements and are worded differently.
const ROUTE_STATE_TEXT = {
  unaffected: "Route not intersected by modeled hazards.",
  alternative: "Alternative road route avoiding modeled hazards.",
  rail_alternative: "No open road route. A theoretical road–rail path exists in the mapped network; service operation is unknown.",
  exposed_only: "No route avoids the modeled hazards. The least-exposed path is shown; it is not safe.",
  no_path: "No path to any model exit exists, with or without the modeled hazards.",
};
function routeText(ra) {
  const dst = ra.target === "destination";
  if(ra.smoke_exposure)return "Open road route with modeled smoke exposure. Route selection uses a hypothetical exposure penalty; minutes remain free-flow estimates.";
  if (ra.state === "exposed_only") return dst ? "No road route to the selected destination avoids the modeled hazards. The least-exposed path is shown; it is not safe."
    : "No road route to any model exit avoids the modeled hazards. The least-exposed path is shown; it is not safe.";
  if (ra.state === "no_path") return dst ? "The selected destination cannot be reached by road from your position, even ignoring the modeled hazards."
    : "No road exit can be reached from your position, even ignoring the modeled hazards.";
  return ROUTE_STATE_TEXT[ra.state] ?? "";
}
// Exposed metres = length actually inside a modeled area hazard shape; closed metres = rest of closed or blocked segments; the total length of the segments involved is kept separate.
function exposureText(ra) {
  return ra.exposed_m.toLocaleString() + " m of the " + ra.length_m.toLocaleString() + " m path lie inside a modeled hazard" +
    (ra.closed_m > 0 ? ", plus " + ra.closed_m.toLocaleString() + " m on closed or blocked road segments" : "") + ".";
}

function reachFromResponders(useState) { return reachFromRespondersWith(useState ? blk : null, useState ? closed : null); }
function reachFromRespondersWith(B, C) {
  const seen = new Uint8Array(N);
  const queue = [];
  for (const asset of assets) {
    if (!hasRole(asset, ["responder"])) continue;
    for (const { i } of asset.access) {
      if (seen[i] || (B && B[i])) continue;
      seen[i] = 1;
      queue.push(i);
    }
  }
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const u = queue[cursor];
    for (let p = outStart[u]; p < outStart[u + 1]; p++) {
      const k = outEdge[p], v = ev[k];
      if (seen[v] || (B && (B[v] || C[k]))) continue;
      seen[v] = 1;
      queue.push(v);
    }
  }
  return seen;
}

let baselineExitCount = 0;
function assetImpact() {
  currentResponse = reachFromResponders(true);
  const isolatedAssets = lostSiteIds(assets, normalReach, currentReach);
  const responseAssets = lostSiteIds(assets, normalResponse, currentResponse);
  const rows = assets.map((asset) => {
    asset.isolated = isolatedAssets.has(asset.id);
    asset.responseLost = responseAssets.has(asset.id);
    return { id: asset.id, isolated: asset.isolated, responseLost: asset.responseLost };
  });
  q("UNWIND $rows AS row MATCH (a:Asset {id:row.id}) SET a.isolated = row.isolated, a.response_lost = row.responseLost", { rows });
  const [{ buildings, services, responders: responseLost }] = q("MATCH (a:Asset) RETURN sum(CASE WHEN a.building AND a.isolated THEN 1 ELSE 0 END) AS buildings, sum(CASE WHEN a.service AND a.isolated THEN 1 ELSE 0 END) AS services, sum(CASE WHEN a.response_lost THEN 1 ELSE 0 END) AS responders");
  currentServices = serviceReach(blk, closed);
  territorialCounts = {buildings,services,responders:responseLost,zones:impactGroup("zones").ids.length};
  const unlinked = assets.filter((asset) => !asset.access.length).length;
  $("#assetStats").textContent = `Mapped sites only. ${unlinked} sites have no modeled road connection. ${responderMapped()
    ? "Responder coverage is limited to mapped locations." : "Responder access is unavailable."}`;
}

/* ---------- counterfactuals: what-if without touching the current scenario ----------
   Every function below only reads. A variant is described by the hazards/segments to leave out or to add; closures and
   blocked junctions are rebuilt from the explicit Hazard -BLOCKS-> ClosureSegment and Hazard -AFFECTS-> Junction relationships,
   so segments that another hazard also closes stay closed. Nothing here writes to Relate or to the state arrays. */
const LIST_CAP = 200;
const sampleIds = (ids) => ({ ids: ids.slice(0, LIST_CAP), total: ids.length, truncated: ids.length > LIST_CAP });
const serviceReach = (B, C) => Object.fromEntries(Object.entries(serviceTargets).map(([category, targets]) =>
  [category, targets.length ? reachExitsWith(B, C, null, targets) : null]));
const responderMapped = () => assets.some((asset) => hasRole(asset, ["responder"]) && asset.access.length);
function readBlockers() {
  return Object.fromEntries(Object.entries(blockerQueries).map(([key, query]) => [key, readEvidence(query)]));
}
function variantSets({ reopenHazards = [], reopenSegments = [], extraKs = [], extraBlocked = [] } = {}, blockers = readBlockers()) {
  const B = new Uint8Array(N), C = new Uint8Array(E);
  const drop = new Set(reopenSegments.map(({ hazard, k }) => `${hazard}|${k}`));
  for (const r of blockers.segments.rows) {
    if (!reopenHazards.includes(r.h) && !drop.has(`${r.h}|${r.k}`)) C[r.k] = 1;
  }
  for (const r of blockers.junctions.rows) if (!reopenHazards.includes(r.h)) B[r.i] = 1;
  for (const k of extraKs) C[k] = 1;
  for (const i of extraBlocked) B[i] = 1;
  return { B, C };
}

function effectsOf(B, C) {
  const reach = reachExitsWith(B, C), response = reachFromRespondersWith(B, C);
  let isolatedNodes = 0;
  const isolatedSet = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (normalReach[i] && !reach[i]) { isolatedSet[i] = 1; isolatedNodes++; }
  const byKind = {}, lost = lostSiteIds(assets, normalReach, reach);
  const responderLost = lostSiteIds(assets, normalResponse, response);
  for (const asset of assets) if (lost.has(asset.id)) byKind[asset.kind] = (byKind[asset.kind] ?? 0) + 1;
  const zones = census.filter((z) => z.junctions.some((i) => isolatedSet[i]));
  const categories = Object.fromEntries(Object.entries(serviceReach(B, C)).map(([category, reachable]) =>
    [category, reachable ? lostSiteIds(assets, normalServices[category], reachable) : null]));
  return {
    isolated_junctions: isolatedNodes, open_junctions_reaching_exit: reach.reduce((n, v) => n + v, 0),
    assets_lost_access: { ...sampleIds([...lost]), by_kind: byKind },
    responder_access_lost: { ...sampleIds([...responderLost]), available: responderMapped() },
    service_access_lost: Object.fromEntries(Object.entries(categories).map(([category, ids]) => [category, ids ? sampleIds([...ids]) : null])),
    zones_with_isolated_junctions: { count: zones.length, population: census.length ? zones.reduce((n, z) => n + (z.population ?? 0), 0) : null, reference_year: territory.populationReferenceYear ?? null, ids: zones.slice(0, LIST_CAP).map((z) => z.id), truncated: zones.length > LIST_CAP },
    _categories: categories, _lostAll: lost, _zonesAll: new Set(zones.map((z) => z.id)), _responderAll: responderLost, _isolatedSet: isolatedSet,
  };
}
const publicEffects = ({ _categories, _lostAll, _zonesAll, _responderAll, _isolatedSet, ...rest }) => rest;
const only = (x, y) => [...x].filter((id) => !y.has(id));
function diffEffects(a, b) {

  return {
    isolated_junctions: b.isolated_junctions - a.isolated_junctions,
    assets_lost_access: b.assets_lost_access.total - a.assets_lost_access.total,
    zones: b.zones_with_isolated_junctions.count - a.zones_with_isolated_junctions.count,
    population: a.zones_with_isolated_junctions.population == null ? null : b.zones_with_isolated_junctions.population - a.zones_with_isolated_junctions.population,
    responder_access_lost: b.responder_access_lost.total - a.responder_access_lost.total,
    assets_regained: only(a._lostAll, b._lostAll).slice(0, LIST_CAP), assets_newly_lost: only(b._lostAll, a._lostAll).slice(0, LIST_CAP),
    samples: {
      assets_regained: sampleIds(only(a._lostAll, b._lostAll)), assets_newly_lost: sampleIds(only(b._lostAll, a._lostAll)),
      zones_regained: sampleIds(only(a._zonesAll, b._zonesAll)), zones_newly_affected: sampleIds(only(b._zonesAll, a._zonesAll)),
    },
    zones_regained: only(a._zonesAll, b._zonesAll).slice(0, LIST_CAP), zones_newly_affected: only(b._zonesAll, a._zonesAll).slice(0, LIST_CAP),
  };
}
// Compare the live scenario with a variant that reopens whole hazards or individual segments (or closes more), without changing state.
function counterfactual(variant) {
  const current = effectsOf(blk, closed), { B, C } = variantSets(variant), result = effectsOf(B, C);
  return { territory: territory.territoryId, dataset_version: territory.datasetVersion, scenario_revision: scenarioRevision, variant,
    current: publicEffects(current), variant_effects: publicEffects(result), delta: diffEffects(current, result), simulated: true };
}
// Hazard definitions -> blocked junctions and closed segments, using the same geometry as the editor. Pure: nothing is written.
function definitionSets(defs) {
  const B = new Uint8Array(N), C = new Uint8Array(E);
  for (const h of defs) {
    const i = snap(h.at), [, lat, lon] = g.nodes[i];
    if (h.kind === "roadname") {
      for (const k of namedRoadEdges(h.name, i, h.r || 3000)) C[k] = 1;
    } else if (isAreaHazard(h.kind)) {
      const fp = areaFootprint(lat, lon, h.r || 450, h.curve);
      fp.affected.forEach((j) => { B[j] = 1; }); fp.ks.forEach((k) => { C[k] = 1; });
    } else if (h.kind === "road") {
      for (const k of h.ks ?? []) if (Number.isInteger(k) && k >= 0 && k < E) C[k] = 1;
    } else if (h.kind === "junction") B[i] = 1;
  }
  return { B, C };
}
// Territorial effects of any scenario definition (a preset or a draft), and the difference between two of them.
function evaluateScenario(sc) { const { B, C } = definitionSets(sc.hazards ?? []); return effectsOf(B, C); }
function compareScenarios(idA, idB) {
  const A = findScenario(idA), Bs = findScenario(idB);
  if (!A || !Bs) return { error: "Unknown scenario id" };
  const ea = evaluateScenario(A), eb = evaluateScenario(Bs);
  return { territory: territory.territoryId, dataset_version: territory.datasetVersion, a: { id: A.id, type: A.type, ...publicEffects(ea) }, b: { id: Bs.id, type: Bs.type, ...publicEffects(eb) }, delta_b_minus_a: diffEffects(ea, eb), simulated: true };
}

function prepareArrays() {
  X = new Float64Array(N); Y = new Float64Array(N);
  g.nodes.forEach((n, i) => { [X[i], Y[i]] = toXY(n[1], n[2]); });
  eu = new Int32Array(E); ev = new Int32Array(E); etime = new Float64Array(E); elen = new Float64Array(E); hwIdx = new Uint8Array(E);
  ename = new Array(E);
  g.edges.forEach((e, k) => { eu[k] = e[0]; ev[k] = e[1]; elen[k] = e[2]; etime[k] = e[2] / e[3]; hwIdx[k] = e[4]; ename[k] = g.names[e[5]] || ""; });
  outStart = new Int32Array(N + 1);
  for (let k = 0; k < E; k++) outStart[eu[k] + 1]++;
  for (let i = 0; i < N; i++) outStart[i + 1] += outStart[i];
  outEdge = new Int32Array(E);
  const fill = outStart.slice(0, N);
  for (let k = 0; k < E; k++) outEdge[fill[eu[k]]++] = k;
  inStart = new Int32Array(N+1);
  for(let k=0;k<E;k++) inStart[ev[k]+1]++;
  for(let i=0;i<N;i++) inStart[i+1]+=inStart[i];
  inEdge = new Int32Array(E); const infill=inStart.slice(0,N);
  for(let k=0;k<E;k++) inEdge[infill[ev[k]]++]=k;
  isolated=new Uint8Array(N);
  normalReach=reachExits(false);
  // undirected segments
  const m = new Map(); segU = []; segV = []; segEdges = []; edgeSeg = new Int32Array(E);
  for (let k = 0; k < E; k++) {
    const a = Math.min(eu[k], ev[k]), b = Math.max(eu[k], ev[k]), key = a * 100003 + b;
    let s = m.get(key);
    if (s === undefined) { s = segU.length; m.set(key, s); segU.push(a); segV.push(b); segEdges.push([]); }
    segEdges[s].push(k); edgeSeg[k] = s;
  }
  risk = new Float32Array(N); blk = new Uint8Array(N); closed = new Uint8Array(E);
  // spatial grid for picking
  GRID = new Map();
  for (let i = 0; i < N; i++) { const key = cell(X[i], Y[i]); (GRID.get(key) || GRID.set(key, []).get(key)).push(i); }
  segOf = Array.from({ length: N }, () => []);
  for (let s = 0; s < segU.length; s++) { segOf[segU[s]].push(s); segOf[segV[s]].push(s); }
}
let GRID, segOf;
const CS = 60;
const cell = (x, y) => Math.floor(x / CS) * 100000 + Math.floor(y / CS);

/* ---------- state sync with Relate ---------- */
function readState() {
  risk.fill(0); blk.fill(0); closed.fill(0);
  for (const r of q("MATCH (j:Junction) WHERE j.risk > 0.0 OR j.blocked = true RETURN j.i AS i, j.risk AS r, j.blocked AS b")) {
    risk[r.i] = r.r; blk[r.i] = r.b ? 1 : 0;
  }
  for (const r of q("MATCH ()-[r:ROAD]->() WHERE r.blocked = true RETURN r.k AS k")) closed[r.k] = 1;
  hazards = q("MATCH (h:Hazard) RETURN h.ks AS ks, h.id AS id, h.kind AS kind, h.label AS label, h.lat AS lat, h.lon AS lon, h.radius AS r, h.geom AS geom, h.scenario_id AS scenario_id, h.event_key AS eventKey, h.secondary AS secondaryJson ORDER BY h.id").map((h) => ({ ...h, curve: h.geom ? JSON.parse(h.geom) : null,secondary:h.secondaryJson?JSON.parse(h.secondaryJson):null }));
}

function recompute() {
  hazardEpoch++;
  q("MATCH (j:Junction) WHERE j.risk > 0.0 OR j.blocked = true SET j.risk = 0.0, j.blocked = false");
  q("MATCH (j:Junction)<-[af:AFFECTS]-(:Hazard) WITH j, max(af.w) AS rk, max(CASE WHEN af.core THEN 1 ELSE 0 END) AS c SET j.risk = rk, j.blocked = CASE WHEN c = 1 THEN true ELSE false END");
  q("MATCH ()-[r:ROAD]->() WHERE r.blocked = true SET r.blocked = false");
  for (const h of q("MATCH (h:Hazard) WHERE h.kind IN ['road', 'fire', 'zone', 'flood'] RETURN h.ks AS ks")) q("MATCH ()-[r:ROAD]->() WHERE r.k IN $ks SET r.blocked = true", { ks: h.ks });
  readState();
  syncSecondaryLinks();
  updateImpact();
}

function isAreaHazard(kind) {
  return kind === "fire" || kind === "zone" || kind === "flood";
}

/* Custom shapes: a closed cubic Bézier path like the Illustrator Pen tool. Each anchor has a position [lat, lon] and a
   smooth handle h = [dx, dy] in map metres (the in-handle mirrors the out-handle); h = null makes it a corner.
   The path is flattened to a polygon; junctions inside are blocked and any directed segment touching it is closed. */
const HANDLE_K = 1 / 6; // Catmull-Rom to Bézier conversion, used for automatic smooth handles
function curveXY(curve) {
  const A = curve.anchors.map((a) => toXY(a.p[0], a.p[1])), H = curve.anchors.map((a) => a.h), n = A.length, P = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, h0 = H[i] ?? [0, 0], h1 = H[j] ?? [0, 0];
    const b1x = A[i][0] + h0[0], b1y = A[i][1] + h0[1], b2x = A[j][0] - h1[0], b2y = A[j][1] - h1[1];
    const steps = Math.max(6, Math.min(48, Math.ceil(Math.hypot(A[j][0] - A[i][0], A[j][1] - A[i][1]) / 10)));
    for (let k = 0; k < steps; k++) {
      const t = k / steps, u = 1 - t, c0 = u * u * u, c1 = 3 * u * u * t, c2 = 3 * u * t * t, c3 = t * t * t;
      P.push([c0 * A[i][0] + c1 * b1x + c2 * b2x + c3 * A[j][0], c0 * A[i][1] + c1 * b1y + c2 * b2y + c3 * A[j][1], i]);
    }
  }
  return { A, H, P };
}
const polyAreaHa = (P) => Math.abs(P.reduce((a, [x, y], i) => a + (x * P[(i + 1) % P.length][1] - P[(i + 1) % P.length][0] * y), 0)) / 2e4;
function smoothHandles(points) { // automatic smooth handles for anchors given as [lat, lon]
  const xy = points.map(([la, lo]) => toXY(la, lo)), n = xy.length;
  return points.map((p, i) => { const a = xy[(i + n - 1) % n], b = xy[(i + 1) % n]; return { p, h: [(b[0] - a[0]) * HANDLE_K, (b[1] - a[1]) * HANDLE_K] }; });
}
function curveExtent(curve) {
  if (!curve) return 0;
  const { P } = curveXY(curve), xs = P.map((q) => q[0]), ys = P.map((q) => q[1]);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 0.75;
}
const curveCentre = (curve) => { const { A } = curveXY(curve); return fromXY(A.reduce((a, q) => a + q[0], 0) / A.length, A.reduce((a, q) => a + q[1], 0) / A.length); };

// Junctions inside the area are blocked, and a directed segment is closed when any part of it lies inside.
function polygonFootprint(P) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const [px, py] of P) { minx = Math.min(minx, px); maxx = Math.max(maxx, px); miny = Math.min(miny, py); maxy = Math.max(maxy, py); }
  // Closed-set geometry shared with the transport layer: a node on the outline, an edge that only touches it and an edge
  // lying along it all count as hit (tests/transport_unit.mjs covers tangent and coincident cases).
  const inPoly = (x, y) => !(x < minx || x > maxx || y < miny || y > maxy) && inPolygon(P, x, y);
  const inside = new Uint8Array(N), affected = [], ks = [];
  for (let j = 0; j < N; j++) if (inPoly(X[j], Y[j])) { inside[j] = 1; affected.push(j); }
  for (let k = 0; k < E; k++) {
    const u = eu[k], v = ev[k];
    if (inside[u] || inside[v]) { ks.push(k); continue; }
    if (Math.max(X[u], X[v]) < minx || Math.min(X[u], X[v]) > maxx || Math.max(Y[u], Y[v]) < miny || Math.min(Y[u], Y[v]) > maxy) continue;
    for (let q = 0, b = P.length - 1; q < P.length; b = q++) if (segmentsIntersect([X[u], Y[u]], [X[v], Y[v]], P[q], P[b])) { ks.push(k); break; }
  }
  return { affected, ks };
}

function areaFootprint(lat, lon, radius, curve) {
  if (curve) return polygonFootprint(curveXY(curve).P);
  const [x, y] = toXY(lat, lon);
  const squaredRadius = radius * radius;
  const affected = [], ks = [];
  for (let j = 0; j < N; j++) {
    if ((X[j] - x) ** 2 + (Y[j] - y) ** 2 <= squaredRadius) affected.push(j);
  }
  for (let k = 0; k < E; k++) {
    const u = eu[k], v = ev[k];
    const dx = X[v] - X[u], dy = Y[v] - Y[u];
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((x - X[u]) * dx + (y - Y[u]) * dy) / length)) : 0;
    if ((X[u] + t * dx - x) ** 2 + (Y[u] + t * dy - y) ** 2 <= squaredRadius) ks.push(k);
  }
  return { affected, ks };
}

function addAffectedJunctions(id, affected) {
  for (let k = 0; k < affected.length; k += 2000) {
    q("MATCH (h:Hazard {id:$id}) UNWIND $ids AS i MATCH (j:Junction {i:i}) CREATE (h)-[:AFFECTS {w:0.0, core:true}]->(j)", { id, ids: affected.slice(k, k + 2000) });
  }
}

// Which exact directed segments a perturbation closes: (:Hazard)-[:BLOCKS]->(:ClosureSegment)-[:FROM|TO]->(:Junction).
function linkClosureSegments(id, ks) {
  const rows = ks.filter((k) => k >= 0).map((k) => ({ k, sid: segmentId(k), way: g.edgeWayIds?.[k] ?? 0, road: ename[k], u: eu[k], v: ev[k] }));
  for (let c = 0; c < rows.length; c += 2000) {
    const part = rows.slice(c, c + 2000);
    q("MATCH (h:Hazard {id:$id}) UNWIND $rows AS x MATCH (a:Junction {i:x.u}), (b:Junction {i:x.v}) CREATE (h)-[:BLOCKS]->(s:ClosureSegment {hazard_id:$id, k:x.k, stable_id:x.sid, way_id:x.way, road:x.road}), (s)-[:FROM]->(a), (s)-[:TO]->(b)", { id, rows: part });
  }
}
function dropClosureSegments(id) {
  q("MATCH (h:Hazard {id:$id})-[:BLOCKS]->(s:ClosureSegment) DETACH DELETE s", { id });
}
let hazardScenario = null; // scenario whose hazards are being created, for provenance

function addHazard(kind, i, rad, ks, custom, curve, restoredLabel, secondaryMeta=null) {
  const id = "h" + String(++hazSeq).padStart(3, "0");
  const names = { fire: "Fire", flood: "Flood", zone: "Closed zone", road: "Road closure", junction: "Junction closure",smoke:"Hypothetical smoke" };
  const label = typeof restoredLabel==="string"&&restoredLabel.length<=200 ? restoredLabel : custom ? `${custom} (${hazSeq})` : `${names[kind]} ${hazSeq}`;
  const [, lat, lon] = g.nodes[i];
  const footprint = isAreaHazard(kind) ? areaFootprint(lat, lon, rad, curve) : null;
  const closedKs = footprint?.ks ?? ks ?? [-1];
  q("CREATE (:Hazard {id:$id, kind:$kind, label:$label, lat:$lat, lon:$lon, radius:$r, ks:$ks, scenario_id:$sc, shape:$shape, geom:$geom,event_key:$eventKey,secondary:$secondary})", { id, kind, label, lat, lon, r: rad, ks: closedKs, sc: hazardScenario?.id ?? "custom", shape: curve ? "curve" : isAreaHazard(kind) ? "circle" : "none", geom: curve ? JSON.stringify(curve) : "",eventKey:secondaryMeta?.eventKey??"",secondary:secondaryMeta?.secondary?JSON.stringify(secondaryMeta.secondary):"" });
  linkClosureSegments(id, closedKs);
  for (const sid of hazardScenario?.sourceIds ?? []) q("MATCH (h:Hazard {id:$id}), (s:Source {id:$sid}) CREATE (h)-[:FROM_SOURCE]->(s)", { id, sid });
  if (footprint) addAffectedJunctions(id, footprint.affected);
  else if (kind === "junction") addAffectedJunctions(id, [i]);
  else if(kind==="smoke"&&curve&&secondaryMeta?.secondary)writeSmokeWeights(id,curve,secondaryMeta.secondary.params.intensity);
  recompute();
  update();
  return id;
}

// Secondary effects reuse the exact same hard-closure mechanisms and retain
// their own provenance. These APIs are internal until native integration tests pass.
const eventKey=()=>globalThis.crypto?.randomUUID?.()??"event-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2);
let secondaryLinksExist=false;
function syncSecondaryLinks(){
  const children=hazards.filter(h=>h.secondary);
  if(!children.length&&!secondaryLinksExist)return;
  q("MATCH (:Hazard)-[r:GENERATES_HYPOTHETICALLY]->(:Hazard) DELETE r");
  q("MATCH (e:HazardEvent) DETACH DELETE e");
  secondaryLinksExist=children.length>0;
  if(!children.length)return;
  const byKey=new Map(hazards.filter(h=>h.eventKey&&!h.secondary).map(h=>[h.eventKey,h]));
  const parents=new Map();
  for(const h of children){
    const s=h.secondary,parent=byKey.get(s.parent);
    if(!parents.has(s.parent)){
      q("CREATE (:HazardEvent {key:$key,label:$label,kind:$kind,active:$active})",{key:s.parent,label:s.parentLabel,kind:SH.SECONDARY_TYPES[s.type],active:!!parent});
      if(parent)q("MATCH (h:Hazard {id:$id}),(e:HazardEvent {key:$key}) CREATE (h)-[:REPRESENTS]->(e)",{id:parent.id,key:s.parent});
      parents.set(s.parent,true);
    }
    q("MATCH (e:HazardEvent {key:$key}),(h:Hazard {id:$id}) CREATE (e)-[:GENERATES_HYPOTHETICALLY]->(h)",{key:s.parent,id:h.id});
    if(parent)q("MATCH (p:Hazard {id:$parent}),(h:Hazard {id:$id}) CREATE (p)-[:GENERATES_HYPOTHETICALLY]->(h)",{parent:parent.id,id:h.id});
  }
}
function writeSmokeWeights(id,curve,intensity){
  const fp=polygonFootprint(curveXY(curve).P);
  // Retain exposure weights on nodes under other hazards so removal of those
  // obstacles does not erase the still-active smoke effect.
  const rows=SH.smokeWeights({...fp,eu,ev,blocked:new Uint8Array(N)},intensity);
  for(let n=0;n<rows.length;n+=2000)q("MATCH (h:Hazard {id:$id}) UNWIND $rows AS x MATCH (j:Junction {i:x.i}) CREATE (h)-[:AFFECTS {w:x.w,core:false}]->(j)",{id,rows:rows.slice(n,n+2000)});
}
function sourceKey(parent){
  if(parent.eventKey)return parent.eventKey;
  const key=eventKey();q("MATCH (h:Hazard {id:$id}) SET h.event_key = $key",{id:parent.id,key});return key;
}
function sourceSmokeCurve(parent,params){
  const center=parent.curve?curveCentre(parent.curve):[parent.lat,parent.lon];
  return {anchors:SH.smokePolygon(toXY(...center),params).map(p=>({p:fromXY(...p),h:null}))};
}
function writeSmokeGeometry(h,curve,params){
  q("MATCH (:Hazard {id:$id})-[a:AFFECTS]->() DELETE a",{id:h.id});
  q("MATCH (h:Hazard {id:$id}) SET h.geom = $geom,h.secondary = $secondary",{id:h.id,geom:JSON.stringify(curve),secondary:JSON.stringify({...h.secondary,params})});
  writeSmokeWeights(h.id,curve,params.intensity);
}
function setSmoke(parentId,raw){
  const parent=hazards.find(h=>h.id===parentId&&h.kind==="fire"&&!h.secondary);
  if(!parent)throw Error("Select an active fire");
  const existing=hazards.find(h=>h.secondary?.type==="smoke"&&h.secondary.parent===parent.eventKey);
  if(raw===null){if(existing)removeHazard(existing.id);return null;}
  const params=SH.validateSmoke(raw),curve=sourceSmokeCurve(parent,params);
  if(existing){writeSmokeGeometry(existing,curve,params);markCustomScenario();recompute();update();return existing.id;}
  if(hazards.length>=50)throw Error("Scenario obstacle limit reached");
  const key=sourceKey(parent),s={id:eventKey(),parent:key,parentLabel:parent.label,type:"smoke",params};
  markCustomScenario();return addHazard("smoke",nearestTo(parent.lat,parent.lon),0,[-1],null,curve,"Smoke · "+parent.label,{secondary:s});
}
function addFloodDamage(parentId,type,{i,ks,radius=450,curve=null}={}){
  const parent=hazards.find(h=>h.id===parentId&&h.kind==="flood"&&!h.secondary);
  if(!parent||!["bridge_damage","landslide","debris"].includes(type))throw Error("Select an active flood and damage type");
  if(hazards.length>=50||!Number.isInteger(i)||i<0||i>=N)throw Error("Invalid damage location");
  const road=type==="bridge_damage";
  if(road&&(!Array.isArray(ks)||!ks.length||ks.some(k=>!Number.isInteger(k)||k<0||k>=E)||new Set(ks.map(k=>edgeSeg[k])).size!==1))throw Error("Select one physical road segment");
  if(!road&&(!Number.isFinite(radius)||radius<150||radius>1500||curve&&!validCurve(curve)))throw Error("Invalid damage area");
  const key=sourceKey(parent),s={id:eventKey(),parent:key,parentLabel:parent.label,type};
  const label={bridge_damage:"Hypothetical road / bridge damage",landslide:"Hypothetical landslide",debris:"Hypothetical debris"}[type];
  markCustomScenario();return addHazard(road?"road":"zone",i,road?0:curve?0:radius,road?segEdges[edgeSeg[ks[0]]]:undefined,null,curve,label,{secondary:s});
}
function secondaryInformation(){
  const children=hazards.filter(h=>h.secondary);
  if(!children.length)return null;
  const evidence=readEvidence("MATCH (e:HazardEvent)-[:GENERATES_HYPOTHETICALLY]->(h:Hazard) RETURN e.key AS source_key,e.label AS source,e.active AS source_active,h.id AS id,h.label AS effect ORDER BY id");
  return {effects:children.map(h=>({id:h.id,label:h.label,type:h.secondary.type,parent:h.secondary.parent,parent_label:h.secondary.parentLabel,params:h.secondary.params??null})),evidence,
    limits:"User-defined hypothetical effects. Smoke is a coarse route-cost weight, not a concentration or predicted travel time. Flood damage is an explicit assumed closure, not a predicted failure."};
}
function compareFloodPhases(key=null){
  const damage=hazards.filter(h=>h.secondary&&h.secondary.type!=="smoke"&&(!key||h.secondary.parent===key));
  const sources=hazards.filter(h=>h.kind==="flood"&&(key?h.eventKey===key:damage.some(d=>d.secondary.parent===h.eventKey)));
  if(!sources.length&&!damage.length)return {error:"No matching flood or retained damage"};
  const reopened=sources.map(h=>h.id),blockers=readBlockers(),variants=[[],reopened,[...reopened,...damage.map(h=>h.id)]];
  const phases=variants.map((reopenHazards,i)=>{
    const {B,C}=variantSets({reopenHazards},blockers);
    const result=effectsOf(B,C),buildings=territory.capabilities.assets==="available"||territory.capabilities.assets==="partial"?assets.filter(a=>a.building&&result._lostAll.has(a.id)).length:null;
    return {phase:["Current","Water receded","Damage repaired"][i],reopened:reopenHazards,buildings_lost:buildings,effects:publicEffects(result)};
  });
  return {source_key:key,phases,simulated:true,limits:"Unrelated hazards and overlapping blockers stay active. Structural accessibility only, no repair duration or cost inferred."};
}
function refreshChildSmoke(parent,curve){
  if(parent.kind!=="fire"||!parent.eventKey)return;
  const h=hazards.find(h=>h.secondary?.type==="smoke"&&h.secondary.parent===parent.eventKey);
  if(h)writeSmokeGeometry(h,sourceSmokeCurve({...parent,curve},h.secondary.params),h.secondary.params);
}

function resizeHazard(id, radius) {
  const hazard = hazards.find((entry) => entry.id === id);
  if (!hazard || hazard.curve || !isAreaHazard(hazard.kind) || !Number.isFinite(radius) || radius < 150 || radius > 1500 || radius === hazard.r) return;
  const { affected, ks } = areaFootprint(hazard.lat, hazard.lon, radius);
  q("MATCH (:Hazard {id:$id})-[a:AFFECTS]->() DELETE a", { id });
  dropClosureSegments(id);
  q("MATCH (h:Hazard {id:$id}) SET h.radius = $radius, h.ks = $ks", { id, radius, ks });
  linkClosureSegments(id, ks);
  addAffectedJunctions(id, affected);
  markCustomScenario();
  recompute();
  update();
}

// Replace the shape of an existing custom-shape hazard (anchor moved, added or removed).
function updateCurve(id, curve) {
  const hazard = hazards.find((entry) => entry.id === id);
  if (!hazard || !hazard.curve || !validCurve(curve)) return;
  const { affected, ks } = polygonFootprint(curveXY(curve).P);
  q("MATCH (:Hazard {id:$id})-[a:AFFECTS]->() DELETE a", { id });
  dropClosureSegments(id);
  q("MATCH (h:Hazard {id:$id}) SET h.geom = $geom, h.ks = $ks", { id, geom: JSON.stringify(curve), ks: ks.length ? ks : [-1] });
  linkClosureSegments(id, ks);
  addAffectedJunctions(id, affected);
  refreshChildSmoke(hazard,curve);
  markCustomScenario();
  recompute();
  update();
}
function validCurve(c) {
  return !!c && Array.isArray(c.anchors) && c.anchors.length >= 3 && c.anchors.length <= 60 && c.anchors.every((a) => a && Array.isArray(a.p) && a.p.length === 2 && a.p.every(Number.isFinite)
    && Math.abs(a.p[0]) <= 90 && Math.abs(a.p[1]) <= 180 && (a.h === null || a.h === undefined || Array.isArray(a.h) && a.h.length === 2 && a.h.every((v) => Number.isFinite(v) && Math.abs(v) <= 50000)));
}

function removeHazard(id) {
  const parent=hazards.find(h=>h.id===id);
  if(parent?.kind==="fire"&&parent.eventKey)for(const h of hazards.filter(h=>h.secondary?.type==="smoke"&&h.secondary.parent===parent.eventKey))q("MATCH (h:Hazard {id:$id}) DETACH DELETE h",{id:h.id});
  dropClosureSegments(id);
  q("MATCH (h:Hazard {id:$id}) DETACH DELETE h", { id });
  markCustomScenario();
  recompute(); update();
}
function clearHazards() {
  q("MATCH (s:ClosureSegment) DETACH DELETE s"); q("MATCH (h:Hazard) DETACH DELETE h"); recompute(); update();
}

/* ---------- routing (Dijkstra over the state read from Relate) ---------- */
class Heap {
  constructor() { this.a = []; }
  push(k, v) { const a = this.a; a.push([k, v]); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break;[a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a, t = a[0], l = a.pop(); if (a.length) { a[0] = l; let i = 0; for (;;) { let m = i; const L = 2 * i + 1, R = L + 1; if (L < a.length && a[L][0] < a[m][0]) m = L; if (R < a.length && a[R][0] < a[m][0]) m = R; if (m === i) break;[a[m], a[i]] = [a[i], a[m]]; i = m; } } return t; }
  get size() { return this.a.length; }
}
function dijkstra(src, useState = true, variant, penalty) {
  const B = variant?.B ?? blk, C = variant?.C ?? closed;
  const dist = new Float64Array(N).fill(Infinity), tm = new Float64Array(N), ln = new Float64Array(N), prev = new Int32Array(N).fill(-1);
  if (src < 0 || (useState && B[src])) return {dist,tm,ln,prev};
  dist[src] = 0; const h = new Heap(); h.push(0, src);
  while (h.size) {
    const [d, u] = h.pop(); if (d > dist[u]) continue;
    for (let p = outStart[u]; p < outStart[u + 1]; p++) {
      const k = outEdge[p], v = ev[k];
      let c = etime[k];
      if (useState) { if (B[u] || B[v] || C[k]) continue;
        if (!variant) c *= 1 + Math.max(risk[u], risk[v]); }
      if (penalty) c *= penalty(k);
      if (d + c < dist[v]) { dist[v] = d + c; tm[v] = tm[u] + etime[k]; ln[v] = ln[u] + elen[k]; prev[v] = k; h.push(d + c, v); }
    }
  }
  return { dist, tm, ln, prev };
}
function pathTo(r, t) { const ks = []; let v = t; while (r.prev[v] >= 0) { ks.push(r.prev[v]); v = eu[r.prev[v]]; } return ks.reverse(); }
function nodesOf(ks, src) { return [src, ...ks.map((k) => ev[k])]; }
function summarize(r, t, src) {
  const reachable = Number.isFinite(r.dist[t]);
  const ks = reachable ? pathTo(r,t) : [];
  return {t,ks,nodes:reachable?nodesOf(ks,src):[],time:reachable?r.tm[t]:null,len:reachable?r.ln[t]:null,weighted:r.dist[t],unsafe:!reachable,reachable};
}
function computeRoadOptions(){
  if(!route?.reachable)return [];
  const targets=dest>=0?[{i:dest,name:"Destination"}]:exits;
  return chooseRoadOptions({primary:route,candidates:dest>=0?[]:ranked,physical:k=>edgeSeg[k],length:k=>elen[k],
    search:avoid=>{
      // Infinity excludes both travel directions of the same physical segment.
      const result=dijkstra(origin,true,undefined,k=>avoid.has(edgeSeg[k])?Infinity:1);
      return targets.map(e=>{
        const c={...e,...summarize(result,e.i,origin)};
        if(c.reachable)c.weighted=c.ks.reduce((sum,k)=>sum+etime[k]*(1+Math.max(risk[eu[k]],risk[ev[k]])),0);
        return c;
      });
    }});
}
function runs(ks) {
  const out = [];
  for (const k of ks) {
    const n = ename[k] || "unnamed road";
    if (out.length && out[out.length - 1].name === n) { out[out.length - 1].len += elen[k]; out[out.length - 1].ks.push(k); }
    else out.push({ name: n, len: elen[k], ks: [k] });
  }
  return out;
}

// Reverse, directed multi-source reachability: can a junction reach any boundary exit?
function reachExits(useState, extraClosures) { return reachExitsWith(useState ? blk : null, useState ? closed : null, useState ? extraClosures : null); }
function reachExitsWith(B, C, extraClosures, targets = exits) {
  const seen=new Uint8Array(N), queue=new Int32Array(N); let first=0,last=0;
  for(const e of targets) if(!seen[e.i] && !(B && B[e.i])) {seen[e.i]=1;queue[last++]=e.i;}
  while(first<last) {
    const v=queue[first++];
    for(let p=inStart[v];p<inStart[v+1];p++) {
      const k=inEdge[p],u=eu[k];
      if(seen[u] || (B && (B[u] || B[v] || C[k] || extraClosures?.has(k)))) continue;
      seen[u]=1;queue[last++]=u;
    }
  }
  return seen;
}
function updateImpact() {
  if(!normalReach) return;
  currentReach=reachExits(true);
  const ids=[];
  let baselineCount=0, remaining=0;
  for(let i=0;i<N;i++) {
    baselineCount+=normalReach[i]; remaining+=currentReach[i];
    isolated[i]=normalReach[i]&&!currentReach[i]?1:0;
    if(isolated[i]) ids.push(i);
  }
  q("MATCH (j:Junction) WHERE j.isolated = true SET j.isolated = false");
  for(let k=0;k<ids.length;k+=2000) q("UNWIND $ids AS i MATCH (j:Junction {i:i}) SET j.isolated = true",{ids:ids.slice(k,k+2000)});
  const rows=q("MATCH (j:Junction) WHERE j.isolated = true RETURN count(j) AS n");
  impact={baseline_junctions:baselineCount,reachable_junctions:remaining,newly_isolated_junctions:rows[0].n};
  assetImpact();
  if (census.length) {
    const exposure = q(censusStats)[0];
    censusExposure = exposure;
    const residents = exposure.population_in_affected_zones.toLocaleString();
    $("#populationStats").textContent = `${residents} residents (${territory.populationLabel}) across ${exposure.zones} zones with newly isolated road nodes. Population of whole census zones, not people isolated. ${territory.populationCoverage ?? ""}`;
  } else { censusExposure=null; $("#populationStats").textContent = "Population data is unavailable for this territory."; }
  const isolatedLabel = impact.newly_isolated_junctions.toLocaleString();
  $("#isolatedCount").textContent = isolatedLabel;
  $("#impactStats").textContent=remaining.toLocaleString() + " road nodes can reach a model exit.";
}
function update() {
  scenarioRevision++;
  if(resilienceEvidenceOpen)hideResilienceEvidence(false);
  if(evidenceReturn){evidenceReturn=null;$("#evidenceReturn").hidden=true;}
  window.__agent?.invalidate();
  if (dependencySelection?.kind === "hazard" && !hazards.some(({ id }) => id === dependencySelection.id)) dependencySelection = null;
  if (mapFocus?.kind === "hazard" && !hazards.some(({ id }) => id === mapFocus.id)) mapFocus = null;
  dependencyPage = 0;
  clearAnalysisPreview();
  route = null; ranked = []; baseline = null; why = ""; baselineExitCount = 0; lastRoad = null; exposureRoute = null; roadOptions = []; selectedRouteOption = null;
  q("MATCH (r:Route) DETACH DELETE r");
  if (origin >= 0) {
    const r = dijkstra(origin, true), r0 = dijkstra(origin, false);
    lastRoad = { r, r0 };
    ranked = exits.map((e) => ({ ...e, ...summarize(r, e.i, origin) })).sort((a, b) => a.weighted - b.weighted);
    const base = exits.map((e) => ({ ...e, ...summarize(r0, e.i, origin) })).sort((a, b) => a.weighted - b.weighted);
    baselineExitCount = base.filter((exit) => exit.reachable).length;
    if (dest >= 0) {
      route = { ...summarize(r, dest, origin), name: "Destination" };
      baseline = { ...summarize(r0, dest, origin), name: "Destination" };
    } else {
      route = ranked[0]; baseline = base[0];
    }
    if (route && route.reachable) {
      q("CREATE (:Route {id:'current', time:$t, length:$l, unsafe:$u, steps:$n})", { t: route.time, l: route.len, u: route.unsafe, n: route.nodes.length });
      const steps = route.nodes.map((i, n) => ({ i, n }));
      for (let k = 0; k < steps.length; k += 2000)
        q("UNWIND $s AS x MATCH (r:Route {id:'current'}) MATCH (j:Junction {i:x.i}) CREATE (r)-[:STEP {n:x.n}]->(j)", { s: steps.slice(k, k + 2000) });
    }
    roadOptions=computeRoadOptions();
    why = explain();
    if (!route?.reachable) exposureRoute = leastExposurePath(origin, dest);
  }
  refreshTransport();
  $("#scenarioContext").textContent = territory.label + " · " + (curScn?.title ?? "Custom scenario");
  { // Assistant starters only offer questions the scenario can answer: pairs and combined effects need two obstacles.
    let n = hazards.length; try { n = activeObstacleCount(); } catch { /* module still initialising */ }
    const pair = $("#pairQuestion"); pair.hidden = n < 1; pair.dataset.intent = n >= 2 ? "pair_recovery" : "";
    pair.textContent = n >= 2 ? "Which two obstacles restore the most building access when removed?" : "Which obstacle should I remove?";
    $("#combinedQuestion").hidden = n < 2;
  }
  panel(); syncHazardEditor();draw();
  if (centralView()==="graph") showGraphMode();
  if(initialSetup!==undefined)window.dispatchEvent(new Event("egress:state"));
}

/* Why is the usual route not used? Answered from the graph. */
function explain() {
  if (!baseline || !baseline.reachable || !route || !hazards.length) return "";
  if (!route.reachable) return (dest >= 0 ? "No open path to the selected destination remains under these scenario closures." : "No model exit is reachable from your position under these scenario closures.");
  const ids = baseline.nodes, ks = baseline.ks;
  let rows = [];
  try {
    rows = q("MATCH (h:Hazard)-[af:AFFECTS]->(j:Junction) WHERE j.i IN $ids RETURN h.label AS hz, count(j) AS n, sum(CASE WHEN af.core THEN 1 ELSE 0 END) AS core ORDER BY core DESC", { ids });
  } catch (e) { console.warn(e); }
  const roads = [];
  for (const h of q("MATCH (h:Hazard) WHERE h.kind IN ['road', 'fire', 'zone', 'flood'] RETURN h.label AS label, h.ks AS ks")) if (!rows.some((r) => r.hz === h.label) && h.ks.some((k) => ks.includes(k))) roads.push(h.label);
  const parts = [...rows.map((r) => `<b>${esc(r.hz)}</b> (${r.core ? r.core + " blocked junctions" : r.n + " junctions in smoke"})`), ...roads.map((l) => `<b>${esc(l)}</b>`)];
  if (!parts.length) return `The hazards you placed do not touch the normal route.`;
  const dmin = (route.time - baseline.time) / 60;
  const same = route.nodes.join() === baseline.nodes.join();
  return same ? `Normal route is only affected by: ${parts.join(", ")} (no better alternative).` : `Normal route is hit by ${parts.join(", ")}. Egress re-routed${isFinite(dmin) ? ` (${dmin >= 0 ? "+" : ""}${dmin.toFixed(1)} min vs normal)` : ""}.`;
}

/* ---------- what-if: apply a closure in Relate, re-route, revert ---------- */
// Segments are grouped by road name AND physical contiguity: two disconnected stretches that share a name are separate
// candidates, labelled by where they lie relative to the territory centre.
function roadGroups() {
  const byName = new Map();
  for (let k = 0; k < E; k++) {
    if (!ename[k] || closed[k] || blk[eu[k]] || blk[ev[k]]) continue;
    if (!byName.has(ename[k])) byName.set(ename[k], []);
    byName.get(ename[k]).push(k);
  }
  const [cx, cy] = toXY(...territory.center), DIRS = ["E", "NE", "N", "NW", "W", "SW", "S", "SE"];
  const groups = new Map();
  for (const [name, ks] of byName) {
    const parent = new Map();
    const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    for (const k of ks) for (const n of [eu[k], ev[k]]) if (!parent.has(n)) parent.set(n, n);
    for (const k of ks) parent.set(find(eu[k]), find(ev[k]));
    const parts = new Map();
    for (const k of ks) { const r = find(eu[k]); if (!parts.has(r)) parts.set(r, []); parts.get(r).push(k); }
    if (parts.size === 1) { groups.set(name, new Set(ks)); continue; }
    const used = new Set();
    for (const part of [...parts.values()].sort((a, b) => b.length - a.length)) {
      let mx = 0, my = 0;
      for (const k of part) { mx += X[eu[k]]; my += Y[eu[k]]; }
      const dx = mx / part.length - cx, dy = cy - my / part.length;
      const dir = DIRS[Math.round(Math.atan2(dy, dx) / (Math.PI / 4) + 8) % 8];
      let label = `${name} (${(Math.hypot(dx, dy) / 1000).toFixed(1)} km ${dir} of centre)`, n = 1;
      while (used.has(label)) label = `${name} (${(Math.hypot(dx, dy) / 1000).toFixed(1)} km ${dir} of centre, #${++n})`;
      used.add(label);
      groups.set(label, new Set(part));
    }
  }
  return groups;
}

function closureImpact(name, edges) {
  const reach = reachExits(true, edges);
  let lost = 0;
  for (let i = 0; i < N; i++) lost += currentReach[i] && !reach[i] ? 1 : 0;
  return { road: name, directed_segments_closed: edges.size, additional_isolated_junctions: lost };
}

function critical() {
  const candidates = roadGroups();
  const results = [...candidates].map(([name, edges]) => closureImpact(name, edges));
  results.sort((a, b) => b.additional_isolated_junctions - a.additional_isolated_junctions || a.road.localeCompare(b.road));
  return results;
}

/* ---------- API for the LLM agent ---------- */
const evidenceQueries = {
  assets: assetStats,
  census: censusStats,
  access: "MATCH (a:Asset)-[r:ACCESSES]->(j:Junction) WHERE a.isolated = true AND a.kind <> 'building' RETURN a.name AS name, a.kind AS category, j.i AS junction, r.method AS access_method, r.metres AS access_distance_m ORDER BY category, name LIMIT 20",
  isolation: "MATCH (j:Junction) WHERE j.isolated = true RETURN count(j) AS newly_isolated_junctions",
  provenance: "MATCH (d:Dataset)-[:USES]->(s:Source) RETURN d.territory_id AS territory, d.version AS dataset_version, s.id AS source, s.title AS title, s.license AS license, s.license_url AS license_url, s.attribution AS attribution, s.license_evidence AS license_evidence, s.reference_period AS reference_period, s.usage AS usage, s.status AS status ORDER BY source",
  context_metrics: "MATCH (d:Dataset)-[:HAS_METRIC]->(m:ContextMetric)-[:FROM_SOURCE]->(s:Source) RETURN m.id AS id, m.label AS label, m.value AS value, m.unit AS unit, m.period AS period, m.scope AS scope, s.id AS source, s.license AS license, s.attribution AS attribution, m.caveat AS caveat ORDER BY id",
  data_gaps: "MATCH (d:Dataset)-[:HAS_GAP]->(g:DataGap) RETURN d.territory_id AS territory, g.item AS item, g.capability AS capability, g.reason AS reason ORDER BY capability, item",
  data_status: "MATCH (d:Dataset) RETURN d.territory_id AS territory, d.version AS dataset_version, d.population_year AS population_year, d.cap_roads AS roads, d.cap_assets AS assets, d.cap_population AS population, d.cap_responders AS responders, d.cap_evacuation_zones AS evacuation_zones, d.cap_historical_hazards AS historical_hazards, d.cap_tourism AS tourism",
  closure_segments: "MATCH (h:Hazard)-[:BLOCKS]->(s:ClosureSegment) RETURN h.label AS hazard, s.road AS road, count(s) AS closed_directed_segments ORDER BY closed_directed_segments DESC LIMIT 20",
  asset_zones: "MATCH (b:CensusBlock)-[:CONTAINS_ASSET]->(a:Asset) WHERE a.isolated = true AND a.kind <> 'building' RETURN b.id AS zone, b.population AS population, a.kind AS category, a.name AS name LIMIT 20",
  transport: "MATCH (t:TransportNode) RETURN t.mode AS mode, t.kind AS kind, t.name AS name, t.status AS status, t.exposed AS inside_hazard, t.road_access AS road_access, t.road_minutes AS road_minutes, t.rail_continues AS rail_continues ORDER BY mode, status, name LIMIT 60",
  rail_cuts: "MATCH (h:Hazard)-[:INTERRUPTS]->(r:RailNode) RETURN h.label AS hazard, count(DISTINCT r) AS rail_nodes_touched ORDER BY rail_nodes_touched DESC",
  exits: "MATCH (e:Exit)-[:AT]->(j:Junction) RETURN e.name AS name, e.side AS side, j.blocked AS closed_junction ORDER BY name",
  closures: "MATCH ()-[r:ROAD]->() WHERE r.blocked = true RETURN r.name AS road, count(r) AS closed_directed_segments ORDER BY closed_directed_segments DESC LIMIT 20",
  affected: "MATCH (h:Hazard)-[:AFFECTS]->(j:Junction) WHERE j.isolated = true RETURN h.label AS hazard, count(j) AS affected_isolated_junctions ORDER BY affected_isolated_junctions DESC LIMIT 20",
};
function graphEvidence(view) {
  const cypher = Object.hasOwn(evidenceQueries, view) ? evidenceQueries[view] : null;
  return cypher ? { cypher, rows: q(cypher) } : { error: "Unknown evidence view" };
}

// Shared human/assistant information contract, assembled from the live Relate counts and route model.
function scenarioInformation() {
  const metric = (id, value, definition, layer="assets") => ({
    value: impactGroup(id).available ? value : null,
    unit: id==="zones"?"areas":"sites",
    availability: !impactGroup(id).available ? "unavailable" : territory.capabilities[layer]==="available" ? "available" : "partial",
    definition, source: id==="zones"?"CensusBlock / CONTAINS": "Asset / ACCESSES and directed reachability"
  });
  const minutes = r => r?.reachable ? +(r.time/60).toFixed(1) : null;
  const cur=minutes(route), normal=minutes(baseline);
  const describe=r=>r?.reachable?{name:r.name,minutes:minutes(r),distance_km:+(r.len/1000).toFixed(1),target_node:g.nodes[r.t]?.[0]??null,smoke_exposure:r!==baseline&&!!r.nodes?.some(i=>risk[i]>0)}:null;
  const strip = h => h.replace(/<[^>]+>/g,"");
  return {
    territory:territory.territoryId,dataset_version:territory.datasetVersion,scenario_revision:scenarioRevision,
    territorial:{
      buildings:metric("buildings",territorialCounts.buildings,"Mapped buildings losing all baseline road access to model exits"),
      services:metric("services",territorialCounts.services,"Mapped service sites losing all baseline road access to model exits"),
      responders:metric("responders",territorialCounts.responders,"Mapped sites no longer reachable from mapped responder sources","responders"),
      zones:metric("zones",territorialCounts.zones,"Census areas containing newly isolated road nodes","population"),
      residents_in_affected_areas:{value:censusExposure?.population_in_affected_zones??null,year:territory.populationReferenceYear??null,
        coverage:territory.populationCoverage??null,definition:"Whole-area census population, not people isolated",source:"CensusBlock / CONTAINS"}
    },
    mobility:{position_set:origin>=0,policy:dest>=0?"same selected destination":"model-selected exit in each state",
      current:describe(route),normal:describe(baseline),
      road_options:roadOptions.map((r,i)=>({id:i+1,...describe(r),max_shared_pct:Math.round(r.overlap*100),shared_access_m:Math.round(r.shared_access_m),primary:i===0})),
      road_corridor_policy:{max_common_initial_access_m:LOCAL_ACCESS_M,shared_physical_segments_after_access_allowed:false,exhaustive:false},
      shared_dependencies:(()=>{const d=routeDependencyInfo();return d?{statement:d.summary.statement,independence_proven:false,pairs:d.pairs.map(p=>({a:p.a,b:p.b,shared_segments:p.segments.length,shared_m:p.shared_m,initial_access_m:p.initial_access_m,later_m:p.later_m,same_road_other_stretch:p.same_road_other_stretch.length})),rail:d.rail?d.rail.with.map(w=>({route:w.route,shared_segments:w.access.segments.length+w.later.segments.length,shared_m:w.access.shared_m+w.later.shared_m})):null,not_inferred:d.not_inferred}:null;})(),
      delay_min:cur==null||normal==null?null:+((route.time-baseline.time)/60).toFixed(1),
      reachable_exits:origin>=0?ranked.filter(e=>e.reachable).length:null,
      normal_reachable_exits:origin>=0?baselineExitCount:null,total_exits:exits.length,
      explanation:strip(why),
      exits:(origin>=0?ranked:exits).map(e=>({id:e.i,name:e.name,side:e.side,reachable:origin>=0?!!e.reachable:null,minutes:minutes(e),
        risk_flag:origin>=0?!!e.reachable&&(!!e.unsafe||e.nodes?.some(i=>risk[i]>0)):null,selected:!!route?.reachable&&route.t===e.i}))
        .sort((a,b)=>(a.minutes??Infinity)-(b.minutes??Infinity)||String(a.name).localeCompare(String(b.name)))
    },
    essential_access:Object.fromEntries(Object.keys(currentServices).map(id=>{
      const m=metric(id,impactGroup(id).ids.length,"Mapped sites losing baseline road access to every eligible mapped "+id+" target");
      const eligible=normalServices[id]?assets.filter(a=>a.access.some(({i})=>normalServices[id][i])):[];
      return [id,{...m,baseline_sites:m.value==null?null:eligible.length,retaining_access:m.value==null?null:eligible.length-m.value,
        mapped_targets:assets.filter(a=>a.access.length&&hasRole(a,SITE_TARGETS[id])).length}];
    })),
    secondary_effects:secondaryInformation(),
    transport:transportInformation(),
    route_assessment:routeAssessment(),
    platform_notice:PLATFORM_NOTICE,
    network:impact
  };
}

function agentScenario() {
  const strip = (h) => h.replace(/<[^>]+>/g, "");
  return {
    territory: territory.territoryId, dataset_version: territory.datasetVersion, scenario_revision: scenarioRevision, scenario: curScn ? { id: curScn.id, type: curScn.type } : { id: "custom" },
    start: origin >= 0 ? { lat: g.nodes[origin][1], lon: g.nodes[origin][2] } : null,
    hazards: hazards.map((h) => ({ id: h.id, label: h.label, kind: h.kind, lat: +h.lat.toFixed(4), lon: +h.lon.toFixed(4), shape: h.curve ? "custom curve" : "circle", radius_m: h.curve ? null : h.r, ...(h.curve ? { anchors: h.curve.anchors.length, area_ha: +polyAreaHa(curveXY(h.curve).P).toFixed(1) } : {}) })),
    route: route && route.reachable ? { exit: route.name, side: route.side, minutes: +mins(route.time), km: +(route.len / 1000).toFixed(1), open_in_scenario: route.reachable,
      via: runs(route.ks).sort((a, b) => b.len - a.len).slice(0, 4).map((r) => r.name), delay_vs_normal_min: baseline && baseline.reachable ? +((route.time - baseline.time) / 60).toFixed(1) : null } : null,
    exits: ranked.map((e) => ({ name: e.name, side: e.side, minutes: e.reachable ? +mins(e.time) : null, status: !e.reachable ? "cut off" : "open in scenario" })),
    impact, why: strip(why), information:scenarioInformation(), graph:relationInformation(),
  };
}
function agentWhatIf(name, groups = roadGroups()) {
  const wanted = String(name).trim().toLowerCase();
  const all = [...groups];
  const exact = all.filter(([label]) => label.toLowerCase() === wanted);
  const matches = exact.length ? exact : all.filter(([label]) => label.toLowerCase().startsWith(wanted + " ("));
  if (matches.length > 1) return { error: "Ambiguous road name: several separate stretches share it. Ask which one, then call again with the full label.", choices: matches.map(([label]) => label).slice(0, 8) };
  if (!matches.length) return { error: "No open mapped segments for that road name." };
  const [road, edges] = matches[0], edgeIds = [...edges].map(segmentId);
  const proofIds = edgeIds.slice(0, 10);
  const evidence = readEvidence("MATCH (a:Junction)-[r:ROAD]->(b:Junction) WHERE r.stable_id IN $ids RETURN r.stable_id AS id, r.name AS name, a.id AS from_node, b.id AS to_node ORDER BY id", { ids: proofIds });
  const result = counterfactual({ extraKs: [...edges] });
  return { ...scope(), road, directed_segments_closed: edges.size, additional_isolated_junctions: result.delta.isolated_junctions,
    sites_losing_exit_access: result.delta.samples.assets_newly_lost, additional_zones_with_isolation: result.delta.zones,
    segments: sampleIds(edgeIds), evidence: [evidence], simulated: true };
}

/* ---------- Dependency evidence and isolated alternatives ---------- */
const evidencePageSize = 10;
const scope = () => ({ territory: territory.territoryId, dataset_version: territory.datasetVersion,
  scenario_revision: scenarioRevision, coverage: territory.coverage, capabilities: territory.capabilities });
const entity = (kind, id) => ({ kind, id });
const siteAvailability = () => ({
  assets: territory.capabilities.assets, responders: responderMapped() ? "partial" : "unavailable",
  ...Object.fromEntries(Object.entries(serviceTargets).map(([key, targets]) => [key, targets.length ? "partial" : "unavailable"])),
  population: territory.capabilities.population, population_year: territory.populationReferenceYear,
});
const hazardTitle = (hazard) => hazard.kind === "road"
  ? "Lift closure · " + hazard.label.replace(/^Closed: /, "")
  : "Remove hazard · " + hazard.label;

function witness(startNodes, variant) {
  for (const i of startNodes) {
    const paths = dijkstra(i, !!variant, variant);
    const exit = exits.filter((e) => Number.isFinite(paths.dist[e.i])).sort((a, b) => paths.dist[a.i] - paths.dist[b.i])[0];
    if (!exit) continue;
    const path = summarize(paths, exit.i, i);
    return { exit: exit.name, exit_node: g.nodes[exit.i][0], access_node: g.nodes[i][0], segments: sampleIds(path.ks.map(segmentId)), nodes: path.nodes };
  }
  return null;
}
const publicWitness = (path) => path && (({ nodes, ...rest }) => rest)(path);

const assetRoot = "MATCH (a:Asset {id:$id}) OPTIONAL MATCH (a)-[:FROM_SOURCE]->(s:Source) RETURN a.id AS id, a.name AS name, a.kind AS category, a.isolated AS isolated, a.response_lost AS responder_loss, s.id AS source, s.title AS source_title, s.reference_period AS period";
const assetLinks = "MATCH (a:Asset {id:$id})-[r:ACCESSES]->(j:Junction) RETURN j.id AS node, j.i AS i, j.blocked AS blocked, j.isolated AS isolated, r.method AS method, r.metres AS metres, r.confidence AS confidence ORDER BY node";
const hazardSegments = "MATCH (:Hazard {id:$id})-[:BLOCKS]->(s:ClosureSegment)-[:FROM]->(a:Junction) MATCH (s)-[:TO]->(b:Junction) RETURN s.stable_id AS segment, s.road AS road, a.id AS from_node, b.id AS to_node ORDER BY segment";
const roadRoot = "MATCH (a:Junction)-[r:ROAD {stable_id:$id}]->(b:Junction) RETURN r.stable_id AS id, r.name AS name, a.id AS from_node, b.id AS to_node, r.blocked AS blocked";
const kmText = (m) => m >= 1000 ? (m / 1000).toFixed(1) + "\u00a0km" : Math.round(m) + "\u00a0m";
// Physical road closed by a set of directed arcs: each stretch between two junctions counts once, whatever the direction.
function closedRoad(ks) {
  const seen = new Set(), byName = new Map();
  let m = 0, unnamed = 0, unnamedK = -1;
  for (const k of ks) {
    if (!(k >= 0)) continue;
    const key = Math.min(eu[k], ev[k]) + "~" + Math.max(eu[k], ev[k]) + "~" + (g.edgeWayIds?.[k] ?? 0);
    if (seen.has(key)) continue;
    seen.add(key); m += elen[k];
    const name = ename[k];
    if (name) { const e = byName.get(name) ?? { name, m: 0, k }; e.m += elen[k]; byName.set(name, e); } else { unnamed += elen[k]; if (unnamedK < 0) unnamedK = k; }
  }
  const streets = [...byName.values()].sort((a, b) => b.m - a.m || a.name.localeCompare(b.name));
  return { m, stretches: seen.size, streets, unnamed_m: unnamed, unnamed_k: unnamedK };
}
const junctionLabel = (id) => { const t = dependencyTitle({ kind: "junction", id }); return t === "Road node" ? "Road junction (unnamed roads)" : "Junction · " + t; };
const roadBlockers = "MATCH (h:Hazard)-[:BLOCKS]->(s:ClosureSegment {stable_id:$id}) RETURN DISTINCT h.id AS id, h.label AS name ORDER BY id";

function dependencyEvidence(kind, id, page = 0) {
  if (!["asset", "hazard", "segment", "junction", "zone", "exit", "isolated", "transport", "rail"].includes(kind)
    || (typeof id !== "string" && !Number.isSafeInteger(id)) || String(id).length > 120) return { error: "Unknown dependency entity." };
  page = Number.isSafeInteger(page) ? Math.min(8000, Math.max(0, page)) : 0;
  const evidence = [], links = [];
  const read = (cypher, params = { id }) => {
    const result = readEvidence(cypher, params);
    evidence.push(result);
    return result.rows;
  };
  const paged = (query, params = { id }) => read(query + " SKIP $skip LIMIT $limit", { ...params, skip: page * evidencePageSize, limit: evidencePageSize });
  const link = (relation, type, value, label, evidenceType = "Dataset") => links.push({ relation, ...entity(type, value), label, evidenceType });
  let root, total = 0, notes = [], baselinePath = null;
  if (kind === "asset") {
    [root] = read(assetRoot);
    if (!root) return { error: "Asset not mapped in this dataset." };
    if (root.source_title) notes.push([root.source_title, root.period].filter(Boolean).join(" · "));
    const access = read(assetLinks, { id });
    const zones = read("MATCH (z:CensusBlock)-[:CONTAINS_ASSET]->(:Asset {id:$id}) RETURN z.id AS id, z.reference_year AS year ORDER BY id");
    total = access.length;
    const canExitNormally = access.some(({ i }) => normalReach[i]);
    const canExitNow = access.some(({ i }) => currentReach[i]);
    const canRespondNormally = access.some(({ i }) => normalResponse[i]);
    const canRespondNow = access.some(({ i }) => currentResponse[i]);
    root.exit_access = !total ? "No modeled road link"
      : canExitNow ? "Road out of the study area available"
      : canExitNormally ? "Cut off: no road out of the study area" : "No road out, even without obstacles";
    root.responder_access = !total || !responderMapped() ? "Not evaluated"
      : canRespondNow ? "Reachable by mapped responders"
      : canRespondNormally ? "Lost mapped responder access" : "No mapped responder reached this site in the baseline";
    for (const row of access.slice(page * evidencePageSize, (page + 1) * evidencePageSize)) {
      link("Accesses", "junction", row.node, `${junctionLabel(row.node)} · ${Number(row.metres).toFixed(0)} m away`);
    }
    if (page === 0) for (const row of zones) link("Contained in", "zone", row.id, `Census zone ${row.id} · ${row.year}`);
    notes.push(access.length ? `${access.length} mapped road access link(s)` : "Road access unavailable");
    if (root.isolated) {
      notes.push("Simulation · All mapped links lost access to model exits.");
      baselinePath = publicWitness(witness(access.filter((row) => normalReach[row.i]).map(({ i }) => i)));
      if (baselinePath) link("Baseline path to exit", "junction", baselinePath.exit_node, baselinePath.exit, "Simulation");
    }
    if (root.responder_loss) notes.push("Simulation · Mapped responders can no longer reach any access link.");
    const lostServices = Object.entries(currentServices).filter(([category, reach]) =>
      reach && access.some(({ i }) => normalServices[category][i]) && !access.some(({ i }) => reach[i])).map(([category]) => category);
    if (lostServices.length) notes.push("Simulation · Lost road access to mapped " + lostServices.join(", ") + ".");
  } else if (kind === "transport") {
    [root] = read("MATCH (t:TransportNode {id:$id}) OPTIONAL MATCH (t)-[:FROM_SOURCE]->(s:Source) RETURN t.id AS id, t.name AS name, t.kind AS category, t.mode AS mode, t.status AS status, t.exposed AS exposed, t.road_access AS road_access, t.road_minutes AS road_minutes, t.rail_continues AS rail_continues, s.title AS source_title, s.reference_period AS period");
    if (!root) return { error: "Transport site not mapped in this dataset." };
    const access = read("MATCH (t:TransportNode {id:$id})-[r:ROAD_ACCESS]->(j:Junction) RETURN j.id AS node, j.i AS i, j.blocked AS blocked, r.method AS method, r.metres AS metres ORDER BY node");
    const hz = read("MATCH (h:Hazard)-[:EXPOSES]->(:TransportNode {id:$id}) RETURN h.id AS id, h.label AS name ORDER BY id");
    total = access.length;
    for (const row of access.slice(0, evidencePageSize)) link("Road access via", "junction", row.node, `${junctionLabel(row.node)} · ${Number(row.metres).toFixed(0)} m`);
    for (const row of hz) link("Inside", "hazard", row.id, row.name, "Assumption");
    if (root.source_title) notes.push([root.source_title, root.period].filter(Boolean).join(" · "));
    notes.push(TRANSPORT_NOTICE);
    notes.push(access.length ? `${access.length} mapped road access link(s)` : "No modeled road link within 150 m");
  } else if (kind === "rail") {
    const railId=Number(id);if(!Number.isSafeInteger(railId)||railId<0||railId>=railModel?.n)return {error:"Rail node not mapped."};
    [root]=read("MATCH (r:RailNode {i:$id}) RETURN r.i AS id,r.boundary AS boundary",{id:railId});
    if(!root)return {error:"Rail node not mapped."};
    const edges=read("MATCH (a:RailNode)-[e:RAIL]->(b:RailNode) WHERE a.i=$id OR b.i=$id RETURN a.i AS from_i,b.i AS to_i,e.k AS k,e.length AS metres,e.blocked AS blocked,e.auxiliary AS auxiliary ORDER BY k",{id:railId});
    total=edges.length;root.blocked=edges.length>0&&edges.every(e=>e.blocked||e.auxiliary);
    for(const e of edges)link("Rail segment","rail",e.from_i===railId?e.to_i:e.from_i,(e.blocked?"Interrupted":"Mapped")+" · "+Math.round(e.metres)+" m");
    notes.push(TRANSPORT_NOTICE);
  } else if (kind === "hazard") {
    [root] = read("MATCH (h:Hazard {id:$id}) RETURN h.id AS id, h.label AS name, h.kind AS category");
    if (!root) return { error: "Obstacle is no longer active." };
    total = read("MATCH (:Hazard {id:$id})-[:BLOCKS]->(s:ClosureSegment) RETURN count(s) AS total")[0].total;
    paged(hazardSegments);
    const closed = closedRoad(hazards.find((h) => h.id === id)?.ks ?? []);
    const closedLinks = [...closed.streets, ...(closed.unnamed_m ? [{ name: "Roads without a mapped name", m: closed.unnamed_m, k: closed.unnamed_k }] : [])];
    if (total) total = closedLinks.length || total;
    for (const st of closedLinks.slice(page * evidencePageSize, (page + 1) * evidencePageSize)) link("Closes", "segment", segmentId(st.k), `${st.name} · ${kmText(st.m)} closed`, "Assumption");
    const refs = read("MATCH (:Hazard {id:$id})-[:FROM_SOURCE]->(s:Source) RETURN s.id AS source, s.title AS title, s.reference_period AS period ORDER BY source");
    notes.push(...refs.map((row) => [row.title, row.period].filter(Boolean).join(" · ")));
    const sh=hazards.find(h=>h.id===id)?.secondary;if(sh){notes.push("Hypothetical secondary effect of "+sh.parentLabel+".");const p=hazards.find(h=>h.eventKey===sh.parent);if(p)link("Generated hypothetically by","hazard",p.id,p.label,"Assumption");else notes.push("Source event no longer active; assumed damage persists.");}
    for(const child of hazards.filter(h=>h.secondary?.parent&&h.secondary.parent===hazards.find(p=>p.id===id)?.eventKey))link("Generates hypothetically","hazard",child.id,child.label,"Assumption");
    const core = read("MATCH (:Hazard {id:$id})-[r:AFFECTS]->(j:Junction) WHERE r.core = true RETURN count(DISTINCT j) AS total");
    notes.push(`${kmText(closed.m)} of road closed on ${closed.streets.length.toLocaleString()} named street${closed.streets.length === 1 ? "" : "s"}${closed.unnamed_m ? " plus " + kmText(closed.unnamed_m) + " of roads without a mapped name" : ""} · ${core[0].total.toLocaleString()} road junctions inside the obstacle. Each stretch is counted once, whatever the direction of travel.`);
    if (!total && core[0].total) {
      const match = "MATCH (:Hazard {id:$id})-[r:AFFECTS]->(j:Junction) WHERE r.core = true";
      total = core[0].total;
      for (const row of paged(match + " RETURN DISTINCT j.id AS id ORDER BY id")) link("Blocks", "junction", row.id, junctionLabel(row.id), "Assumption");
    }
  } else if (kind === "segment") {
    [root] = read(roadRoot);
    if (!root) return { error: "Segment not mapped in this dataset." };
    total = read("MATCH (h:Hazard)-[:BLOCKS]->(:ClosureSegment {stable_id:$id}) RETURN count(DISTINCT h) AS total")[0].total;
    for (const row of paged(roadBlockers)) link("Blocked by", "hazard", row.id, row.name, "Assumption");
    link("From", "junction", root.from_node, junctionLabel(root.from_node));
    link("To", "junction", root.to_node, junctionLabel(root.to_node));
    notes.push(root.blocked ? "Simulation · Segment closed" : "Simulation · Segment open");
    const refs = read("MATCH (:Dataset)-[:USES]->(s:Source) WHERE s.id = $source RETURN s.id AS source, s.title AS title, s.reference_period AS period", { source: "osm" });
    notes.push(...refs.map((row) => [row.title, row.period].filter(Boolean).join(" · ")));
  } else if (kind === "exit") {
    const i = Number(id);
    [root] = read("MATCH (e:Exit)-[:AT]->(j:Junction {i:$i}) RETURN e.name AS name, e.side AS side, j.id AS node, j.blocked AS blocked", { i });
    if (!root) return { error: "Exit not mapped in this dataset." };
    if (root.name === "Unnamed road") root.name = `${root.side} exit`;
    const access = ranked.find((entry) => entry.i === i);
    notes.push(root.blocked ? "Exit blocked by an obstacle." : access
      ? access.reachable ? "Reachable from your position." : "No route from your position."
      : "Set a position to check whether you can reach this exit.");
    link("Access via", "junction", root.node, "Connecting road node");
  } else if (kind === "zone") {
    [root] = read("MATCH (z:CensusBlock {id:$id}) OPTIONAL MATCH (z)-[:FROM_SOURCE]->(s:Source) RETURN z.id AS id, z.population AS population, z.reference_year AS year, s.id AS source, s.title AS title");
    if (!root) return { error: "Census zone not mapped in this dataset." };
    const match = "MATCH (:CensusBlock {id:$id})-[:CONTAINS]->(j:Junction) WHERE j.isolated = true";
    total = read(match + " RETURN count(DISTINCT j) AS total")[0].total;
    for (const row of paged(match + " RETURN DISTINCT j.id AS id ORDER BY id")) link("Contains newly isolated", "junction", row.id, junctionLabel(row.id), "Simulation");
    notes.push(`${total} newly isolated road nodes · ${root.title ?? "Census"} ${root.year} · ${root.population?.toLocaleString() ?? "Unavailable"} residents in the whole zone`);
  } else if (kind === "junction") {
    id = Number(id);
    const i = nodeById.get(id);
    if (i === undefined) return { error: "Road node not mapped in this dataset." };
    [root] = read("MATCH (j:Junction {i:$i}) RETURN j.id AS id, j.isolated AS isolated, j.blocked AS blocked", { i });
    const incoming = [
      ["Accessed by", "asset", "MATCH (a:Asset)-[:ACCESSES]->(:Junction {i:$i})", "a", "a.name", "Dataset"],
      ["Contained in", "zone", "MATCH (z:CensusBlock)-[:CONTAINS]->(:Junction {i:$i})", "z", "z.id", "Dataset"],
      ["Blocked by", "hazard", "MATCH (h:Hazard)-[r:AFFECTS]->(:Junction {i:$i}) WHERE r.core = true", "h", "h.label", "Assumption"],
    ];
    for (const [relation, type, match, variable, name, evidenceType] of incoming) {
      total = Math.max(total, read(match + ` RETURN count(DISTINCT ${variable}) AS total`, { i })[0].total);
      for (const row of paged(match + ` RETURN DISTINCT ${variable}.id AS id, ${name} AS name ORDER BY id`, { i })) link(relation, type, row.id, row.name || row.id, evidenceType);
    }
    notes.push(root.blocked ? "Simulation · Road node blocked"
      : root.isolated ? "Simulation · Newly isolated from model exits"
      : currentReach[i] ? "Simulation · Can reach a model exit" : "Simulation · No model exit reachable in the baseline");
  } else {
    root = { name: "Newly isolated road nodes" };
    const match = "MATCH (j:Junction) WHERE j.isolated = true";
    total = read(match + " RETURN count(j) AS total")[0].total;
    for (const row of paged(match + " RETURN j.id AS id ORDER BY id")) link("Example", "junction", row.id, junctionLabel(row.id), "Simulation");
    notes.push(`${total.toLocaleString()} road nodes lost access to model exits.`);
  }
  return { ...scope(), entity: { kind, id, ...root }, notes, links, page, page_size: evidencePageSize,
    paginated_total: total, baseline_path: baselinePath, availability: siteAvailability(), evidence };
}

let nodeById = new Map(), analysisCache, restorationPreview, dependencySelection, dependencyPage = 0;
let mapFocus;
let renderedDependency;
function analysisSnapshot() {
  if (analysisCache?.revision === scenarioRevision) return analysisCache;
  const blockers = readBlockers();
  const active = new Set([...blockers.segments.rows, ...blockers.junctions.rows].map(({ h }) => h));
  analysisCache = { revision: scenarioRevision, blockers, current: effectsOf(blk, closed),
    candidates: hazards.filter(({ id }) => active.has(id)).sort((a, b) => a.id.localeCompare(b.id)), results: new Map() };
  return analysisCache;
}
function evaluateAlternative(snapshot, action) {
  if (snapshot.results.has(action.id)) return snapshot.results.get(action.id);
  const started = performance.now();
  const variant = { reopenHazards: [action.id] };
  const sets = variantSets(variant, snapshot.blockers);
  const alternative = effectsOf(sets.B, sets.C), current = snapshot.current;
  const recovered = only(current._lostAll, alternative._lostAll);
  const responderIds = only(current._responderAll, alternative._responderAll);
  const zoneIds = only(current._zonesAll, alternative._zonesAll);
  const { counts, proofs } = aggregateRecovery(readEvidence, recovered, responderIds, zoneIds);
  const candidateEdges = action.ks.filter((k) => k >= 0);
  const reopened = candidateEdges.filter((k) => !sets.C[k] && !sets.B[eu[k]] && !sets.B[ev[k]]);
  const result = {
    id: action.id, label: hazardTitle(action), kind: action.kind, simulated: true,
    counts: { nodes: current.isolated_junctions - alternative.isolated_junctions,
      buildings: counts.buildings, services: counts.services, responders: responderMapped() ? counts.responders : null,
      zones: census.length ? counts.zones : null,
      ...Object.fromEntries(Object.keys(SITE_TARGETS).map((key) => [key, current._categories[key] ? only(current._categories[key], alternative._categories[key]).length : null])) },
    sites: sampleIds(recovered), responder_sites: sampleIds(responderIds), zones: sampleIds(zoneIds),
    segments: sampleIds(candidateEdges.map(segmentId)), reopened: sampleIds(reopened.map(segmentId)),
    evidence: proofs, elapsed_ms: Math.round(performance.now() - started), sets, recovered, reopenedEdges: reopened, candidateEdges, action,
  };
  snapshot.results.set(action.id, result);
  return result;
}
const comparisonLimit = 20;
const publicAlternative = ({ sets, recovered, reopenedEdges, candidateEdges, action, witnessNodes, ...result }) => result;
function restorationDetail(result) {
  const site = assets.find(({ id }) => id === result.recovered[0]);
  const path = site ? witness(site.access.map(({ i }) => i), result.sets) : null;
  result.witnessNodes = path?.nodes;
  return { ...publicAlternative(result), witness: publicWitness(path), witness_asset: site?.id ?? null,
    blocker_evidence: dependencyEvidence("hazard", result.id).evidence,
    dependencies: site ? dependencyEvidence("asset", site.id) : null };
}
async function compareRestorations(metric = "nodes", candidateId, signal) {
  if (!Object.hasOwn(METRICS, metric)) return { error: "Unknown restoration metric." };
  const snapshot = analysisSnapshot(), sessionScope = scope();
  const candidates = candidateId ? snapshot.candidates.filter(({ id }) => id === candidateId) : snapshot.candidates.slice(0, comparisonLimit);
  if (candidateId && !candidates.length) return { error: "Unknown or inactive obstacle." };
  const start = performance.now(), results = [];
  for (const action of candidates) {
    await sleep(0);
    if (signal?.aborted || scenarioRevision !== snapshot.revision) return { cancelled: true };
    results.push(evaluateAlternative(snapshot, action));
  }
  results.sort((a, b) => (b.counts[metric] ?? -1) - (a.counts[metric] ?? -1) || a.id.localeCompare(b.id));
  return { ...sessionScope, metric, metric_definitions: METRICS, availability: siteAvailability(),
    tested: results.length, eligible: snapshot.candidates.length, elapsed_ms: Math.round(performance.now() - start),
    method: "One active action removed at a time. Baseline-relative directed reachability in JavaScript. Relate joins and counts distinct eligible sites and census zones.",
    results: results.map((result) => candidateId ? restorationDetail(result)
      : ({ id: result.id, label: result.label, counts: result.counts, elapsed_ms: result.elapsed_ms })) };
}

/* ---------- Resilience intelligence: adapter between web/resilience.js, the routing engine and the Relate ledger ----------
   JavaScript computes directed reachability on the original topology (effectsOf, the same engine as Impact). resilience.js does the exact set
   algebra. resilience-store.js writes the results to Relate and answers named native queries. Nothing here changes hazards, road flags,
   asset flags, selection or share state: the only graph writes are analysis-ledger nodes and their relationships. */
const sortedNums = (xs) => [...xs].sort((a, b) => a - b);
let resilience = { cache: null, engine: null, sig: null, runs: new Map(), order: [], job: null, seq: 0, writes: 0 };
let resilienceQueue = Promise.resolve();
function serializeResilience(task) {
  const pending = resilienceQueue.then(task);
  resilienceQueue = pending.catch(() => {});
  return pending;
}
// Impact and Assistant can request a run at the same time in the workspace.
// Queue their UI requests before runResilience, which otherwise cancels the previous run.
let uiAnalysisQueue=Promise.resolve(), uiAnalysisPending=0;
function queueUiAnalysis(task,signal){
  if(!workspace?.active()&&!uiAnalysisPending)return task();
  const epoch=hazardEpoch;uiAnalysisPending++;
  const pending=uiAnalysisQueue.then(()=>signal?.aborted||epoch!==hazardEpoch?{cancelled:true}:task());
  uiAnalysisQueue=pending.catch(()=>{}).finally(()=>{uiAnalysisPending--;});
  return pending;
}
const runImpactAnalysis=args=>queueUiAnalysis(()=>runResilience(args),args.signal);
const RESILIENCE_REASONS = {
  responders: "No mapped responder site with a road link in this dataset.",
  healthcare: "No mapped healthcare site with a road link in this dataset.", food: "No mapped food site with a road link in this dataset.",
  fuel: "No mapped fuel site with a road link in this dataset.", zones: "No census zones in this dataset.",
};
function blockerCrossCheck(blockers) {
  const ks = new Set(blockers.segments.rows.map((r) => r.k)), js = new Set(blockers.junctions.rows.map((r) => r.i));
  let closedOnly = 0, queriedOnly = 0, blockedOnly = 0, queriedBlockedOnly = 0;
  for (let k = 0; k < E; k++) { if (closed[k] && !ks.has(k)) closedOnly++; }
  for (const k of ks) if (!closed[k]) queriedOnly++;
  for (let i = 0; i < N; i++) { if (blk[i] && !js.has(i)) blockedOnly++; }
  for (const i of js) if (!blk[i]) queriedBlockedOnly++;
  const ok = !closedOnly && !queriedOnly && !blockedOnly && !queriedBlockedOnly;
  return { ok, closed_not_in_relate: closedOnly, relate_not_closed: queriedOnly, blocked_not_in_relate: blockedOnly, relate_not_blocked: queriedBlockedOnly };
}
// Active actions = live hazards with at least one blocked directed segment or junction in Relate (blockerQueries is authoritative).
function resilienceActions(blockers) {
  const segs = new Map(), juns = new Map();
  for (const r of blockers.segments.rows) { if (!segs.has(r.h)) segs.set(r.h, []); segs.get(r.h).push(r.k); }
  for (const r of blockers.junctions.rows) { if (!juns.has(r.h)) juns.set(r.h, []); juns.get(r.h).push(r.i); }
  return hazards.filter(({ id }) => segs.has(id) || juns.has(id)).sort((a, b) => (a.id < b.id ? -1 : 1)).map((h) => {
    const ks = sortedNums(segs.get(h.id) ?? []), is = sortedNums(juns.get(h.id) ?? []);
    const stable = ks.map(segmentId).sort(), osm = is.map((i) => g.nodes[i][0]).sort((a, b) => a - b);
    return { id: h.id, label: h.label, kind: h.kind, size: ks.length + is.length, ks, is, stable, osm,
      definition: { kind: h.kind, label: h.label, lat: h.lat, lon: h.lon, radius: h.r, geometry: h.curve ?? null, blocked_segments: stable.length, blocked_junctions: osm.length, segment_sample: stable.slice(0, 40) },
      definition_hash: RI.hash53(JSON.stringify([stable, osm])), fingerprint_parts: { id: h.id, kind: h.kind, label: h.label, lat: h.lat, lon: h.lon, r: h.r, geom: h.curve ?? null, segments_hash: RI.hash53(stable.join("|")), junctions_hash: RI.hash53(osm.join("|")) } };
  });
}
function lossSetsOf(e) {
  const sets = {}, reasons = {}, byId = new Map(assets.map((a) => [a.id, a]));
  const nodes = new Set(); for (let i = 0; i < N; i++) if (e._isolatedSet[i]) nodes.add(g.nodes[i][0]);
  sets.nodes = nodes;
  sets.buildings = new Set([...e._lostAll].filter((id) => byId.get(id)?.building));
  sets.services = new Set([...e._lostAll].filter((id) => isService(byId.get(id))));
  sets.responders = responderMapped() ? new Set(e._responderAll) : null;
  for (const key of Object.keys(SITE_TARGETS)) sets[key] = e._categories[key] ? new Set(e._categories[key]) : null;
  sets.zones = census.length ? new Set(e._zonesAll) : null;
  for (const m of RI.METRIC_KEYS) reasons[m] = sets[m] ? null : RESILIENCE_REASONS[m] ?? "Not available";
  return { sets, reasons };
}
function resilienceSession() {
  const blockers = readBlockers(), check = blockerCrossCheck(blockers);
  if (!check.ok) return { error: "blocker_mismatch", message: "Relate blockers do not match the live scenario; analysis not run.", check };
  const actions = resilienceActions(blockers);
  const scope = RI.makeScope({ territory_id: territory.territoryId, dataset_version: territory.datasetVersion, scenario_revision: scenarioRevision, hazards: actions.map((a) => a.fingerprint_parts) });
  return { blockers, actions, scope, check, epoch: hazardEpoch };
}
function resilienceEngine(session) {
  const eng = { signal: null, epoch: session.epoch, scope: session.scope, actions: session.actions.map(({ id, label, kind, size }) => ({ id, label, kind, size })), blockers: session.blockers,
    actionById: new Map(session.actions.map((a) => [a.id, a])),
    evaluate(removed) {
      const started = performance.now(), sets = variantSets({ reopenHazards: removed }, session.blockers), out = lossSetsOf(effectsOf(sets.B, sets.C));
      return { ...out, ms: Math.round((performance.now() - started) * 10) / 10 };
    },
    isCurrent() { return !this.signal?.aborted && this.epoch === hazardEpoch && territory?.territoryId === session.scope.territory_id; },
    yieldToHost: () => new Promise((r) => setTimeout(r, 0)) };
  return eng;
}
const heapMb = () => (typeof process !== "undefined" && process.memoryUsage ? process.memoryUsage().heapUsed : performance.memory?.usedJSHeapSize ?? null);
const resilienceMetricLabel = (m) => METRICS[m];
function countedQ() { return (c, p) => { resilience.writes++; return q(c, p); }; }
function wipeResilience() { resilience.cache = null; resilience.engine = null; resilience.sig = null; }
function resilienceScopeNow() { try { return resilienceSession(); } catch (error) { return { error: error.message }; } }

// Runs both analyses (restoration pairs/singles and combined effects) on the live scenario, then records them in the Relate ledger.
async function runResilience({ metric = "buildings", actionIds, signal, onProgress, materialize = 3, singlesOnly = false } = {}) {
  if (!Object.hasOwn(METRICS, metric)) return { error: "Unknown metric." };
  resilience.job?.abort();
  const job = new AbortController(); resilience.job = job;
  const abort = () => job.abort(); signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) job.abort();
  const requestedEpoch = hazardEpoch;
  return serializeResilience(async () => {
  const started = performance.now(), heap0 = heapMb(); let peak = heap0 ?? 0; resilience.writes = 0;
  try {
    if (job.signal.aborted || requestedEpoch !== hazardEpoch) return { cancelled: true };
    const session = resilienceSession();
    if (session.error) return session;
    if (!session.actions.length) return { status: "empty", scope: session.scope, message: "No active obstacles to analyse." };
    if (actionIds !== undefined && (!Array.isArray(actionIds) || actionIds.length === 0 || actionIds.length > 12 || actionIds.some((id) => !session.actions.some((a) => a.id === id)))) return { error: "Select 1–12 active obstacles." };
    const engine = resilienceEngine(session), cache = new RI.VariantCache(engine);
    engine.signal = job.signal;
    resilience.engine = engine; resilience.cache = cache; resilience.sig = session.scope.scenario_fingerprint; resilience.session = session;
    const opts = { scope: session.scope, metric, actionIds, signal: job.signal, cache, onProgress, singlesOnly };
    const restoration = await RI.analyzeRestorations(engine, opts);
    if (restoration.cancelled) return { cancelled: true };
    const interaction = singlesOnly ? { status: "unavailable", pairs: [], warnings: [], coverage: { ...restoration.coverage, tested_pairs: 0, eligible_pairs: 0 }, detail: new Map() } : await RI.analyzeInteractions(engine, { ...opts, actionIds: restoration.coverage.pair_action_ids?.length ? restoration.coverage.pair_action_ids : actionIds });
    if (interaction.cancelled) return { cancelled: true };
    peak = Math.max(peak, heapMb() ?? 0);
    const analysisMs = Math.round(performance.now() - started);
    const id = "an_" + RI.hash53(session.scope.scenario_fingerprint + "|" + (++resilience.seq) + "|" + Date.now() + "|ledger");
    const created = new Date().toISOString();
    const run = { id, scope: session.scope, metric, restoration, interaction, session, scenarioLabel: curScn?.title??"Custom scenario", createdAt: created, seq: resilience.seq, requestedActionIds: actionIds ? [...actionIds] : null, singlesOnly, ledger: { status: "pending" }, epoch: session.epoch, cache,
      actions: session.actions.map((a) => ({ id: a.id, label: a.label, kind: a.kind, definition: a.definition, definition_hash: a.definition_hash, segments: a.ks.map((k) => ({ stable_id: segmentId(k), from_id: g.nodes[eu[k]][0], to_id: g.nodes[ev[k]][0], physical_id: `w${g.edgeWayIds?.[k] ?? 0}:${Math.min(g.nodes[eu[k]][0],g.nodes[ev[k]][0])}~${Math.max(g.nodes[eu[k]][0],g.nodes[ev[k]][0])}` })), junctions: a.osm })),
      currentCounts: restoration.current_loss_counts };
    const t0 = performance.now(), cq = countedQ();
    try {
      const written = await ledger.writeRun(cq, run, { isCurrent: () => engine.isCurrent(), yieldToHost: engine.yieldToHost, deferVerification: true });
      if (written.cancelled) return { cancelled: true };
      run.ledger = { status: "pending", written: written.written };
      const top = [...RI.rankCandidates(restoration.candidates, metric, { actionCount: restoration.coverage.tested_pairs ? 2 : 1 }).slice(0, Math.ceil(materialize / 2)), ...RI.rankInteractions(interaction, metric).slice(0, Math.max(1, materialize - Math.ceil(materialize / 2)))];
      for (const c of top.slice(0, Math.max(2, materialize))) {
        const detail = (c.kind === "interaction" ? interaction : restoration).detail.get(c.candidate_id);
        const r = await ledger.materializeCandidate(cq, id, c, detail, { isCurrent: () => engine.isCurrent(), yieldToHost: engine.yieldToHost });
        if (r.cancelled) { ledger.deleteRun(cq, id); return { cancelled: true }; }
        if (r.status === "verification_failed" || r.status === "unknown_candidate") throw Error("Native membership verification failed for " + c.candidate_id);
        run.ledger.materialized = { ...(run.ledger.materialized ?? {}), [c.candidate_id]: r.status };
      }
      if (!engine.isCurrent()) { ledger.deleteRun(cq, id); return { cancelled: true }; }
      cq("MATCH (r:AnalysisRun {id:$id}) SET r.status = 'verified'", {id});
      run.ledger.status = "verified";
    } catch (error) {
      run.ledger = { status: "failed", error: String(error.message ?? error).slice(0, 300) };
      try { ledger.deleteRun(cq, id); } catch { /* keep the failure status */ }
    }
    if (!engine.isCurrent()) { try { ledger.deleteRun(cq, id); } catch {} return { cancelled: true }; }
    if (run.ledger.status !== "verified") return { error: "Relate verification failed. Previous verified analyses were preserved.", ledger: run.ledger };
    peak = Math.max(peak, heapMb() ?? 0);
    run.performance = { total_ms: Math.round(performance.now() - started), analysis_ms: analysisMs, ledger_ms: Math.round(performance.now() - t0), ledger_writes: resilience.writes,
      variants: RI.summarizeTimes(cache.stats.ms), variants_computed: cache.stats.computed, cache_hits: cache.stats.hits, peak_heap_mb: peak ? Math.round(peak / 1048576) : null, heap_start_mb: heap0 ? Math.round(heap0 / 1048576) : null };
    if (run.ledger.status === "verified") ledger.evictOldRuns(cq, ledger.LEDGER_MAX_RUNS).forEach((old) => { resilience.runs.delete(old); resilience.order = resilience.order.filter((x) => x !== old); });
    resilience.runs.set(id, run); resilience.order = [...resilience.order.filter((x) => x !== id), id];
    if (resilience.order.length > ledger.LEDGER_MAX_RUNS) { const old = resilience.order.shift(); resilience.runs.delete(old); }
    return publicRun(run);
  } finally { signal?.removeEventListener("abort", abort); if (resilience.job === job) resilience.job = null; }
  });
}
const publicRun = (run) => ({ analysis_id: run.id, scope: run.scope, action_labels: Object.fromEntries(run.actions.map((a) => [a.id, a.label])), metric: run.metric, status: run.restoration.status, coverage: run.restoration.coverage, interaction_coverage: run.interaction.coverage,
  baseline_loss_counts: run.restoration.baseline_loss_counts, current_loss_counts: run.restoration.current_loss_counts,
  candidates: run.restoration.candidates, pairs: run.interaction.pairs ?? [], warnings: [...run.restoration.warnings, ...run.interaction.warnings], ledger: run.ledger, performance: run.performance,
  metric_definitions: METRICS, availability: siteAvailability(), method: "Exact loss sets from directed reachability in JavaScript on the original topology; set algebra in JavaScript; results recorded and queried in Relate." });
const currentRun = (analysisId) => {
  const run = resilience.runs.get(analysisId);
  if (!run) return { error: "Unknown analysis. Run the analysis again." };
  if (run.epoch !== hazardEpoch || run.scope.territory_id !== territory.territoryId) return { error: "This analysis refers to an earlier scenario. Run it again." };
  return { run };
};
const lastResilience = () => { const id = resilience.order.at(-1); return id ? currentRun(id).run ?? null : null; };
const candidateOf = (run, id) => run.restoration.candidates.find((c) => c.candidate_id === id) ?? run.interaction.pairs?.find((c) => c.candidate_id === id);
const detailOf = (run, id) => run.restoration.detail.get(id) ?? run.interaction.detail.get(id);

// Directed witness path for one member of a loss/recovery set, verified on the original arcs of the variant.
function resilienceWitness(run, removed, metric, siteId) {
  const variant = variantSets({ reopenHazards: removed }, run.session.blockers);
  const byId = new Map(assets.map((a) => [a.id, a]));
  let starts = [], targets = exits.map((e) => e.i), responderSources = false;
  if (metric === "nodes") { const i = nodeById.get(Number(siteId)); starts = i === undefined ? [] : [i]; }
  else if (metric === "zones") {
    const z = census.find((c) => c.id === siteId);
    const cur = effectsOf(blk, closed)._isolatedSet;
    starts = (z?.junctions ?? []).filter((i) => cur[i]);
  } else {
    const site = byId.get(siteId); starts = (site?.access ?? []).map(({ i }) => i);
    if (Object.hasOwn(SITE_TARGETS, metric)) targets = serviceTargets[metric].map(({ i }) => i);
    if (metric === "responders") { responderSources = true; targets = starts; starts = assets.filter((a) => hasRole(a, ["responder"])).flatMap((a) => a.access.map(({ i }) => i)); }
  }
  if (!starts.length) return { available: false, reason: "No mapped road link for this member." };
  const goal = new Set(targets); let best = null;
  const tried = new Set();
  for (const s of starts) {
    if (tried.has(s)) continue; tried.add(s);
    const r = dijkstra(s, true, variant);
    for (const t of goal) if (Number.isFinite(r.dist[t]) && (!best || r.dist[t] < best.d)) best = { d: r.dist[t], r, s, t };
  }
  if (!best) return { available: false, reason: "No directed path in the variant for this member." };
  const ks = pathTo(best.r, best.t);
  let valid = !variant.B[best.s] && !variant.B[best.t];
  for (let n = 0; n < ks.length; n++) valid &&= !variant.C[ks[n]] && !variant.B[eu[ks[n]]] && !variant.B[ev[ks[n]]] && (n === 0 ? eu[ks[n]] === best.s : ev[ks[n - 1]] === eu[ks[n]]);
  if (ks.length && ev[ks.at(-1)] !== best.t) valid = false;
  const kind = metric === "responders" ? "responder_to_site" : Object.hasOwn(SITE_TARGETS, metric) ? "site_to_" + metric : "site_to_exit";
  return { available: valid, kind, member: siteId, verified_on_original_arcs: valid, start_node: g.nodes[best.s][0], end_node: g.nodes[best.t][0], segments: sampleIds(ks.map(segmentId)), nodes: nodesOf(ks, best.s), metres: Math.round(ks.reduce((n, k) => n + elen[k], 0)),
    note: "An example path in the hypothetical variant, not a proof of a complete cut and not a safe route." };
}
// Restoration: the path that exists once the candidate actions are removed. Interaction: the path in each background where only one of the two
// actions is active (the site is reachable there but not when both are active).
function candidateWitnesses(run, candidate, metric, site) {
  const label = (id) => run.actions.find((a) => a.id === id)?.label ?? id;
  if (candidate.kind !== "interaction") return [{ variant: "Without " + candidate.action_ids.map(label).join(" and "), ...resilienceWitness(run, candidate.action_ids, metric, site) }];
  const [a, b] = candidate.action_ids;
  return [{ variant: label(a) + " active, " + label(b) + " removed (other obstacles fixed)", ...resilienceWitness(run, [b], metric, site) }, { variant: label(b) + " active, " + label(a) + " removed (other obstacles fixed)", ...resilienceWitness(run, [a], metric, site) }];
}
function exactMembers(run, candidate, metric, which) {
  const d = detailOf(run, candidate.candidate_id);
  if (d.kind === "interaction") { const s = d.sets[metric]; return which === "joint" ? s.combined_only : which === "overlap" ? s.overlap : s.both; }
  return which === "joint" ? d.joint?.[metric] ?? new Set() : which === "overlap" ? d.overlap?.[metric] ?? new Set() : d.gained[metric];
}
const memberRow = (metric, id) => {
  if (metric === "nodes") return { id, kind: "junction", name: "Road node " + id };
  if (metric === "zones") { const z = census.find((c) => c.id === id); return { id, kind: "zone", name: "Census zone " + id, population_context: z?.population ?? null }; }
  const a = assets.find((x) => x.id === id); return { id, kind: "asset", name: a?.name || `Mapped ${a?.building ? "building" : "site"} ${String(id).replace(/^(way|node|relation)\//, "")}`, category: a?.kind ?? null, source_id: a?.sourceId ?? null };
};

// Evidence for one candidate and metric: exact members (paged), native queries actually executed, witness, blockers still active.
async function resilienceEvidence(args = {}, signal) { return serializeResilience(() => resilienceEvidenceLocked(args,signal)); }
async function resilienceEvidenceLocked({ analysis_id, candidate_id, metric, page = 0, view } = {}, signal) {
  if(signal?.aborted)return {cancelled:true};
  const found = currentRun(analysis_id); if (found.error) return found;
  const { run } = found, candidate = candidateOf(run, candidate_id);
  if (!candidate) return { error: "Unknown candidate for this analysis." };
  if (!Object.hasOwn(METRICS, metric)) return { error: "Unknown metric." };
  const cm = candidate.metrics[metric];
  if (cm?.available === false) return { scope: run.scope, analysis_id, candidate_id, metric, available: false, reason: cm.reason, limitations: "Unavailable is not zero." };
  page = Number.isSafeInteger(page) ? Math.min(2000, Math.max(0, page)) : 0;
  if (run.ledger.status !== "verified") return { error: "The Relate ledger for this analysis is not verified (" + run.ledger.status + "). Counts are available; native evidence is not.", ledger: run.ledger };
  const cq = countedQ(), detail = detailOf(run, candidate_id);
  let mat = run.ledger.materialized?.[candidate_id], verification = null;
  if (mat !== "complete") {
    const r = await ledger.materializeCandidate(cq, run.id, candidate, detail, { isCurrent: () => !signal?.aborted && hazardEpoch === run.epoch, yieldToHost: () => new Promise((resolve) => setTimeout(resolve, 0)) });
    if (r.cancelled) return { cancelled: true };
    mat = r.status; verification = r.verification ?? null;
    run.ledger.materialized = { ...(run.ledger.materialized ?? {}), [candidate_id]: mat };
  }
  if (signal?.aborted || hazardEpoch !== run.epoch) return { cancelled: true };
  const jointCount = candidate.kind === "interaction" ? cm.combined_only : candidate.kind === "pair" ? cm.joint_extra : 0;
  const chosen = candidate.kind === "single" ? "all" : ["all", "joint"].includes(view) ? view : jointCount > 0 ? "joint" : "all";
  const base = { scope: run.scope, analysis_id, candidate_id, metric, available: true, kind: candidate.kind, action_ids: candidate.action_ids,
    action_labels: candidate.action_ids.map((id) => run.actions.find((a) => a.id === id)?.label), counts: cm, membership_status: mat, verification, page, page_size: 10, simulated: true, scenario_label:run.scenarioLabel??"Current scenario", territory_label:territory.label,
    nature: "Counterfactual evidence about a hypothetical change; mapped facts are the territory layers." };
  if (mat !== "complete") return { ...base, members: null, queries: [], limitations: "Exact native membership is not materialized for this candidate (" + mat + "). Counts above are exact engine counts; no native membership parity is claimed." };
  const members = sortedIds(exactMembers(run, candidate, metric, chosen === "joint" ? "joint" : "all"));
  const rel = candidate.kind === "single" || chosen === "all" ? (candidate.kind === "interaction" ? "loses" : "recovers") : "joint_only";
  const target = metric === "nodes" ? "nodes" : metric === "zones" ? "zones" : "assets";
  const params = { run: run.id, candidate: candidate_id, metric }, paged = { ...params, skip: page * 10, limit: 10 };
  const safeQuery=(name,args)=>{try{const r=ledger.runQuery(cq,name,args);if(!r?.error)return r;return {query:name,title:name,error:r.error,params:args,rows:[],row_count:0,elapsed_ms:0,executed:false};}catch(e){return {query:name,title:name,error:String(e?.message??e),params:args,rows:[],row_count:0,elapsed_ms:0,executed:false};}};
  const queries = [safeQuery( rel === "joint_only" ? "joint_only_total" : "count_" + rel, params),
    safeQuery(rel === "joint_only" ? "joint_only_" + target : `members_${rel}_${target}`, paged),
    safeQuery("candidate_metrics", { run: run.id, candidate: candidate_id })];
  for (let i = 0; i < queries.length; i++) if (queries[i]?.error) queries[i] = { query: "error", title: "Query not executed", error: queries[i].error, cypher: "", params: {}, rows: [], row_count: 0, elapsed_ms: 0, executed: false };
  const remainingParams = { run: run.id, removed: candidate.action_ids };
  const remaining = candidate.kind === "interaction" ? null : safeQuery("remaining_blockers", { ...remainingParams, skip: 0, limit: 25 });
  const remainingTotal = remaining ? safeQuery("remaining_blockers_total", remainingParams) : null;
  if (remaining) queries.push(remaining, remainingTotal);
  const memberPage = members.slice(page * 10, page * 10 + 10);
  if (target === "assets" && memberPage.length) queries.push(safeQuery(`access_page_${rel}`, {...params, members:memberPage}));
  const access_labels=Object.fromEntries((queries.find(x=>x.query?.startsWith("access_page_"))?.rows??[]).filter(r=>r.access_node!=null).map(r=>[String(r.access_node),dependencyTitle({kind:"junction",id:r.access_node})]));
  const site = memberPage[0] ?? null;
  const witnesses = site !== null ? candidateWitnesses(run, candidate, metric, site) : [{ available: false, reason: "No member to illustrate." }];
  const w = witnesses.find((x) => x.available) ?? witnesses[0];
  const still = remaining?.rows ?? [];
  const action_segments = Object.fromEntries(candidate.action_ids.map((id) => { const a = run.actions.find((a) => a.id === id); const proof = safeQuery("action_segments", { run: run.id, action: `${run.id}|${id}`, skip: 0, limit: 3 }); queries.push(proof); const labels=new Map((a?.segments??[]).map(s=>[s.stable_id,ename[segmentIndexById.get(s.stable_id)]??""]));
    // Use original directed arc indexes; the full graph may never have been opened.
    const action=run.session.actions.find(x=>x.id===id);const names=new Map((action?.ks??[]).map(k=>[segmentId(k),ename[k]||"Unnamed road"]));
    return [id, { total: a?.segments.length ?? 0, rows: (proof.rows??[]).map(r=>({...r,road_label:names.get(r.segment)||labels.get(r.segment)||"Unnamed road"})), junctions: a?.junctions ?? [] }]; }));
  return { ...base, action_segments, access_labels, view: chosen, member_total: members.length, members: { page, total: members.length, rows: memberPage.map((id,index) => {const r=memberRow(metric,id);return {...r,display_name:r.kind==="junction"?dependencyTitle(r):r.kind==="asset"&&/^Mapped (building|site) \d/.test(r.name)?`${r.name.startsWith("Mapped building")?"Mapped building":"Mapped site"} ${page*10+index+1}`:r.name};}), truncated: members.length > (page + 1) * 10 },
    witness: w.nodes ? (({ nodes, ...rest }) => rest)(w) : w, witnesses: witnesses.map((x) => (x.nodes ? (({ nodes, ...rest }) => rest)(x) : x)), witness_member: site, queries, still_blocked: still, still_blocked_total: remainingTotal?.rows?.[0]?.total ?? null,
    limitations: "Native queries read relationships written from the JavaScript results: they prove native query capability and storage parity, not independent geographic validation." };
}

// A preview is built only from an executed candidate, never from a label supplied by a caller. It never changes the scenario.
function previewResilience({ analysis_id, candidate_id, metric }) {
  const found = currentRun(analysis_id); if (found.error) return false;
  const { run } = found, candidate = candidateOf(run, candidate_id);
  if (!candidate || !Object.hasOwn(METRICS, metric) || candidate.metrics[metric]?.available === false) return false;
  const actions = candidate.action_ids.map((id) => run.session.actions.find((a) => a.id === id)), edges = [...new Set(actions.flatMap((a) => a.ks))];
  const interaction = candidate.kind === "interaction";
  const variant = variantSets({ reopenHazards: interaction ? [] : candidate.action_ids }, run.session.blockers);
  const reopened = interaction ? [] : edges.filter((k) => !variant.C[k] && !variant.B[eu[k]] && !variant.B[ev[k]]);
  const d = detailOf(run, candidate_id);
  const members = exactMembers(run, candidate, metric, interaction && candidate.metrics[metric].combined_only>0 ? "joint" : "all");
  const sites = new Set(metric === "nodes" || metric === "zones" ? [] : members);
  const memberNodes = metric === "nodes" ? [...members].map((id) => nodeById.get(Number(id))).filter(Number.isInteger) : [];
  const memberZones = metric === "zones" ? census.filter((z) => members.has(z.id)) : [];
  const affectedJunctions = [...new Set(actions.flatMap((a) => a.is))];
  const site = RI.witnessSite(d, metric), w = !interaction && site !== null ? candidateWitnesses(run, candidate, metric, site).find((x) => x.available) : null;
  const first = actions[0];
  const touched = new Set(edges.map((k) => edgeSeg[k]));
  const mixed = new Set(), physicalOpen = new Set();
  for (const k of touched) {
    const arcs = segEdges[k] ?? [];
    const open = arcs.filter((arc) => !variant.C[arc] && !variant.B[eu[arc]] && !variant.B[ev[arc]]);
    if (open.length && open.length < arcs.length) mixed.add(k);
    else if (open.length) physicalOpen.add(k);
  }
  showAnalysisPreview({ action: { ...first, lat: first.definition.lat, lon: first.definition.lon, label: (interaction ? "Combined effect · " : candidate.action_ids.length > 1 ? "Remove both · " : "Remove · ") + actions.map((a) => a.label.replace(/^Closed: /, "")).join(" + ") }, edges, reopened, closing: interaction,
    interaction, mixed, physicalOpen, affectedJunctions, memberNodes, memberZones, variant, path: w?.available ? { nodes: w.nodes } : null,
    site: w?.available && sites.size ? assets.find((a) => a.id === site) : null, sites });
  return true;
}
/* ---------- Saved analyses and their relational comparison (R06) ---------- */
// Only analyses recorded in the Relate ledger of THIS dataset, still held in this tab (the last three), can be compared.
// Nothing here touches hazards, flags, routes or the share state: it reads ledger relationships to the territory's own nodes.
function savedAnalyses() {
  const rows = ledger.runQuery(q, "runs", {}).rows ?? [];
  return rows.filter((r) => r.status === "verified" && resilience.runs.has(r.id) && r.territory === territory.territoryId && r.dataset_version === territory.datasetVersion)
    .sort((x, y) => y.seq - x.seq).slice(0, ledger.LEDGER_MAX_RUNS).map((r) => { const run = resilience.runs.get(r.id);
      return { id: r.id, seq: r.seq, created_at: r.created_at, territory_id: r.territory, dataset_version: r.dataset_version, scenario_fingerprint: r.scenario_fingerprint, tested: r.tested, eligible: r.eligible, metric: r.metric,
        scenario_label:run.scenarioLabel??"Earlier scenario", obstacles: run.actions.map((a) => a.label), current: run.epoch === hazardEpoch }; });
}
const matchRow = (r) => { const interaction = r.kind === "interaction_pair", fig = (side) => (r[side + "_available"] === false ? null : interaction ? r[side + "_both"] : r[side + "_recovered"]);
  const a = fig("a"), b = fig("b");
  return { kind: r.kind, label_a: r.a_label, label_b: r.b_label, a_candidate: r.a_candidate, b_candidate: r.b_candidate, figure: interaction ? "additional loss when both act" : "regained",
    a: { available: r.a_available !== false, value: a, joint: interaction ? r.a_combined_only : r.a_joint_extra, membership: r.a_membership },
    b: { available: r.b_available !== false, value: b, joint: interaction ? r.b_combined_only : r.b_joint_extra, membership: r.b_membership }, change: a == null || b == null ? null : b - a }; };
async function compareSavedAnalyses({ run_a, run_b, metric = "buildings", candidate_a, candidate_b, relationship, part, page = 0 } = {}) {
  return serializeResilience(async () => {
    if (!Object.hasOwn(METRICS, metric)) return { error: "Unknown measure." };
    if (!run_a || !run_b || run_a === run_b) return { error: "Pick two different analyses." };
    const saved = savedAnalyses(), A = saved.find((r) => r.id === run_a), B = saved.find((r) => r.id === run_b);
    if (!A || !B) return { error: "One of these analyses is no longer stored (only the last three of this dataset are kept). Run it again." };
    const base = { type: "resilience_saved_comparison_v2", metric, metric_label: METRICS[metric], runs: [A, B], same_scenario: A.scenario_fingerprint === B.scenario_fingerprint,
      note: A.scenario_fingerprint === B.scenario_fingerprint ? "Both analyses were run on the same scenario." : "The scenarios differ: other active obstacles (the background) are not the same, so the same blocked footprint can give different results. Candidates are matched by their blocked footprint, never by label or ID." };
    const m = ledger.runQuery(q, "compare_candidates", { a: run_a, b: run_b, metric, skip: 0, limit: 50 });
    if (m.error || m.executed === false) return { error: m.error ?? "The comparison query did not run." };
    const matches = m.rows.map(matchRow);
    const out = { ...base, matches, truncated: matches.length >= 50, queries: [{ name: "compare_candidates", title: m.title, cypher: m.cypher, params: m.params, row_count: m.row_count, executed: true }],
      comparable: matches.length > 0, comparison_note: matches.length ? "" : "No candidate has the same blocked footprint in both analyses. Nothing is compared, and this is not equality." };
    if (candidate_a === undefined && candidate_b === undefined) return out;
    const pair = matches.find((x) => x.a_candidate === candidate_a && x.b_candidate === candidate_b);
    if (!pair) return { ...out, error: "These two candidates are not a matched pair." };
    const sel = { candidate_a, candidate_b, kind: pair.kind, label_a: pair.label_a, label_b: pair.label_b, a: pair.a, b: pair.b };
    if (!pair.a.available || !pair.b.available) return { ...out, selection: { ...sel, membership: { status: "unavailable", message: "This measure is unavailable for " + (pair.a.available ? "analysis B" : pair.b.available ? "analysis A" : "both analyses") + ". Unavailable is not zero; no members are compared." } } };
    const status = {};
    const statusKey=(run,id)=>`${run}|${id}`;
    for (const [run, id] of [[run_a, candidate_a], [run_b, candidate_b]]) {
      const rr = resilience.runs.get(run), cand = rr && candidateOf(rr, id);
      if (!cand) return { ...out, selection: { ...sel, membership: { status: "unavailable", message: "This analysis is no longer stored. Run it again." } } };
      const has = ledger.runQuery(q, "candidate_metrics", { run, candidate: id }).rows?.find((r) => r.metric === metric)?.membership;
      if (has === "complete") { status[statusKey(run,id)] = "complete"; continue; }
      try {
        const r = await ledger.materializeCandidate(q, run, cand, detailOf(rr, id), { isCurrent: () => resilience.runs.has(run) && territory?.territoryId === rr.scope.territory_id, yieldToHost: () => new Promise((resolve) => setTimeout(resolve, 0)) });
        status[statusKey(run,id)] = r.cancelled ? "cancelled" : r.status;
      } catch (error) { status[statusKey(run,id)] = "failed"; }
    }
    if (status[statusKey(run_a,candidate_a)] !== "complete" || status[statusKey(run_b,candidate_b)] !== "complete") {
      const why = Object.values(status).includes("not_materialized_over_budget") ? "The exact member lists exceed the in-memory budget for a saved analysis." : "The exact member lists could not be built and verified.";
      return { ...out, selection: { ...sel, membership: { status: "not_available", detail: status, message: why + " Only the aggregate counts above are shown; no intersection or difference is estimated." } } };
    }
    const membership = ledger.compareMembership(q, { run_a, run_b, cand_a: candidate_a, cand_b: candidate_b, metric, kind: pair.kind });
    out.queries.push(...membership.queries);
    if (!membership.executed || !membership.validated) return { ...out, selection: { ...sel, membership: { status: "not_validated", relations: membership.relations, message: "The native set counts did not reconcile with each analysis's own totals, so no intersection or difference is shown." } } };
    const selection = { ...sel, membership: { status: "complete", validated: true, relations: membership.relations } };
    if (relationship && part) {
      if(!membership.relations.some(r=>r.relationship===relationship)||!["common","only_a","only_b"].includes(part))return {...out,selection,error:"This comparison part is not available for the selected candidate."};
      const rows = ledger.compareMembers(q, { run_a, run_b, cand_a: candidate_a, cand_b: candidate_b, metric, relationship, part, skip: Math.max(0, page | 0) * 10, limit: 10 });
      if (rows.error) return { ...out, selection, error: rows.error };
      const rel = membership.relations.find((r) => r.relationship === relationship), total = rel ? (part === "common" ? rel.common : part === "only_a" ? rel.only_a : rel.only_b) : null;
      selection.members = { relationship, part, page: Math.max(0, page | 0), total, rows: rows.rows.map((r) => ({ id: r.id, name: r.name ?? null, source: r.source ?? null, population_context: r.population_context ?? null })) };
      out.queries.push({ name: rows.query, title: rows.title, cypher: rows.cypher, params: rows.params, row_count: rows.row_count, executed: rows.executed !== false });
    }
    return { ...out, selection };
  });
}
/* ---------- Assistant tools over the same engine (compact, typed, bounded) ---------- */
async function assistantRun(metric, actionIds, signal, singlesOnly = false) {
  return queueUiAnalysis(()=>{
    const last = lastResilience();
    if (!signal?.aborted && last && last.metric === metric && !actionIds?.length && !last.requestedActionIds && last.singlesOnly === singlesOnly && last.epoch === hazardEpoch && last.ledger.status === "verified") return publicRun(last);
    return runResilience({ metric, actionIds, signal, materialize: 2, singlesOnly });
  },signal);
}
const compactCandidate = (run, c, metric) => { const m = c.metrics[metric] ?? {}; return { candidate_id: c.candidate_id, kind: c.kind, action_ids: c.action_ids, actions: c.action_ids.map((id) => run.action_labels[id] ?? id), available: m.available !== false, reason: m.available === false ? m.reason : null,
  ...(c.kind === "interaction" ? { background_loss: m.background_loss, a_increment: m.a_increment, b_increment: m.b_increment, both_increment: m.both_increment, combined_only: m.combined_only, overlap: m.overlap } : { recovered: m.recovered_count, remaining_loss: m.remaining_loss_count, joint_extra: m.joint_extra, overlap: m.overlap_count, ...(c.kind==="pair"?{single_recoveries:c.action_ids.map(id=>{const s=run.candidates.find(x=>x.action_ids.length===1&&x.action_ids[0]===id)?.metrics[metric];return s?.available?s.recovered_count:null;})}:{}) }) }; };
const assistantResilience = {
  async compare({ metric, max_actions = 2, action_count, action_ids }, signal) {
    // action_count is the exact size the user asked for ("which two"); max_actions is only an upper bound ("up to two").
    const exact = action_count === 1 || action_count === 2 ? action_count : null, singlesOnly = exact === 1 || (exact == null && max_actions === 1);
    const r = await assistantRun(metric, action_ids, signal, singlesOnly);
    if (r.cancelled) return { cancelled: true };
    if (r.error || r.status === "empty") return { error: r.message ?? r.error ?? "No active obstacles to analyse." };
    const size = exact ?? (singlesOnly ? 1 : null);
    const rows = RI.rankCandidates(r.candidates, metric, { actionCount: size ?? undefined }).filter((c) => size == null || c.action_ids.length === size);
    const best = rows[0], bestSingle = size == null ? RI.rankCandidates(r.candidates, metric, { actionCount: 1 })[0] : null;
    const pairTested = r.candidates.some((c) => c.action_ids.length === 2);
    const out = { type: "resilience_recovery", analysis_id: r.analysis_id, scope: r.scope, metric, metric_label: METRICS[metric], coverage: r.coverage, warnings: r.warnings.slice(0, 4), requested_action_count: exact ?? `up to ${max_actions}`,
      pairs_testable: pairTested,
      note: "Each candidate removes the named obstacles; every other active obstacle stays in force. Counts are distinct. joint_extra counts items recovered only when both are removed. Hypothetical model edit; scenario unchanged.",
      results: rows.slice(0, 10).map((c) => compactCandidate(r, c, metric)), omitted: Math.max(0, rows.length - 10) };
    if (exact === 2 && !pairTested) out.pair_note = "No pair exists or was testable: at least two eligible active obstacles are required. No single obstacle is presented as a pair.";
    if (size == null && best && best.action_ids.length === 1 && pairTested) out.pair_note = "The best tested candidate is a single obstacle: no tested pair recovers more (ties favour fewer actions).";
    if (size == null && best?.action_ids.length === 2 && bestSingle) out.best_single = compactCandidate(r, bestSingle, metric);
    return out;
  },
  async combined({ metric, action_ids }, signal) {
    const r = await assistantRun(metric, action_ids, signal);
    if (r.cancelled) return { cancelled: true };
    if (r.error || r.status === "empty") return { error: r.message ?? r.error ?? "No active obstacles to analyse." };
    const rows = RI.rankInteractions({ pairs: r.pairs }, metric);
    return { type: "resilience_combined", analysis_id: r.analysis_id, scope: r.scope, metric, metric_label: METRICS[metric], coverage: r.interaction_coverage, warnings: r.warnings.slice(0, 4),
      note: "For each pair the other active obstacles are the fixed background. combined_only = losses that appear only when both are active; overlap = losses either obstacle causes alone. Hypothetical model edit; scenario unchanged.",
      results: rows.slice(0, 10).map((c) => compactCandidate(r, c, metric)), omitted: Math.max(0, rows.length - 10) };
  },
  async evidence(args, signal) {
    const e = await resilienceEvidence(args,signal);
    if (!e || e.error || e.cancelled) return e ?? { error: "No evidence." };
    return { type: "resilience_evidence", analysis_id: e.analysis_id, candidate_id: e.candidate_id, metric: e.metric, available: e.available, reason: e.reason, kind: e.kind, actions: e.action_labels, counts: e.counts, view: e.view, member_total: e.member_total,
      membership_status: e.membership_status, members: e.members, witness: e.witness, witness_member: e.witness_member,
      queries: (e.queries ?? []).map((x) => ({ name: x.query, title: x.title, cypher: x.cypher, params: x.params, row_count: x.row_count, executed: x.executed })), still_blocked: (e.still_blocked ?? []).slice(0, 10), still_blocked_total: e.still_blocked_total, limitations: e.limitations };
  },
  compareSaved({ run_a, run_b, metric = "buildings" } = {}) {
    if (!Object.hasOwn(METRICS, metric)) return { error: "Unknown metric." };
    const runs = ledger.runQuery(q, "runs", {}).rows ?? [], byId = new Map(runs.map((r) => [r.id, r]));
    if (byId.get(run_a)?.status !== "verified" || byId.get(run_b)?.status !== "verified") return { error: "Unknown saved analysis. Saved analyses: " + (runs.map((r) => r.id).join(", ") || "none") + "." };
    const rows = ledger.runQuery(q, "compare_runs", { a: run_a, b: run_b, metric, skip: 0, limit: 50 });
    if (rows.error) return rows;
    const same = byId.get(run_a).scenario_fingerprint === byId.get(run_b).scenario_fingerprint;
    return { type: "resilience_saved_comparison", metric, runs: [byId.get(run_a), byId.get(run_b)].map((r) => ({ id: r.id, status: r.status, dataset_version: r.dataset_version, scenario_fingerprint: r.scenario_fingerprint, created_at: r.created_at })), same_scenario: same,
      note: same ? "Both analyses share one scenario fingerprint." : "The scenarios differ; candidates are matched by their blocked footprint, not by label.", rows: rows.rows ?? [], matched_candidates: (rows.rows ?? []).length, truncated: (rows.rows ?? []).length >= 50,
      comparable: (rows.rows ?? []).length > 0 && rows.executed !== false,
      comparison_note: (rows.rows ?? []).length === 0 ? "No candidate has the same blocked footprint in both analyses, so they are not comparable. This is not equality and not a zero difference." : (rows.rows ?? []).length >= 50 ? "Only the first 50 matched candidates are shown." : "Aggregate counts of candidates matched by blocked footprint; exact member intersections between runs are not computed.",
      retention: "Analyses are kept only for this browser tab session; the oldest of the last three is dropped when a fourth is verified.",
      query: { name: "compare_runs", cypher: rows.cypher, params: rows.params, executed: rows.executed !== false } };
  },
};
// JSON export of the current analysis: scope, coverage, exact counts per candidate and metric, action definitions (hashes), ledger status. Member lists stay in Relate evidence.
function exportResilience(analysisId, selectedMetric) {
  const run = analysisId ? currentRun(analysisId).run : lastResilience(); if (!run) return null;
  const pub = publicRun(run);
  return { format: "egress-resilience-analysis", format_version: 1, exported_at: new Date().toISOString(), analysis_id: pub.analysis_id, scope: pub.scope, metric: Object.hasOwn(METRICS, selectedMetric) ? selectedMetric : pub.metric, shortlist_metric: pub.metric, metric_definitions: pub.metric_definitions, availability: pub.availability,
    coverage: pub.coverage, interaction_coverage: pub.interaction_coverage, warnings: pub.warnings, actions: run.actions.map((a) => ({ id: a.id, label: a.label, kind: a.kind, blocked_segments: a.segments.length, blocked_junctions: a.junctions.length, definition_hash: a.definition_hash })),
    candidates: pub.candidates, interactions: pub.pairs, ledger: { status: pub.ledger.status }, method: pub.method,
    limitations: "Hypothetical model edits on mapped features; not physically executable interventions; no costs, times or capacities; counts are not people. Member lists are available through the Evidence view (native Relate queries)." };
}
function resilienceSummaryForAssistant() { const run = lastResilience(); return run ? { analysis_id: run.id, metric: run.metric } : null; }

/* ---------- Resilience UI glue ---------- */
let resilienceUi, resilienceEvidenceOpen = false, resilienceEvidenceHandlers = null;
let obstacleCountEpoch = -1, obstacleCount = 0;
const activeObstacleCount = () => {
  if (obstacleCountEpoch !== hazardEpoch) {
    const blockers = readBlockers(); obstacleCount = new Set([...blockers.segments.rows, ...blockers.junctions.rows].map((r) => r.h)).size; obstacleCountEpoch = hazardEpoch;
  }
  return obstacleCount;
};
let evidenceSeq = 0, evidenceReturn = null;
// Last request wins: every page/view change takes a sequence number; a late answer for an older request, or one that arrives
// after the evidence view was closed, is dropped. A failed request keeps the current page and offers a retry.
async function loadEvidencePage(ev, patch, selected = null) {
  const seq = ++evidenceSeq, handlers = resilienceEvidenceHandlers, req = { analysis_id: ev.analysis_id, candidate_id: ev.candidate_id, metric: ev.metric, page: ev.page, view: ev.view, ...patch };
  const box = $("#resilienceEvidence");
  const control=document.activeElement?.dataset?.pageControl,anchor=control?box.querySelector(".ev-pager"):box.querySelector(".ev-views");
  const reading={scroll:box.scrollTop,anchor:anchor?.classList.contains("ev-pager")?".ev-pager":".ev-views",offset:anchor?.getBoundingClientRect().top,control,open:[...box.querySelectorAll("details[data-ev-section][open]")].map(d=>d.dataset.evSection)};
  box.setAttribute("aria-busy", "true");
  let next, failure = null;
  try { next = await resilienceEvidence(req); } catch (error) { failure = String(error?.message ?? error); }
  if (seq !== evidenceSeq || !handlers || handlers !== resilienceEvidenceHandlers || !resilienceEvidenceOpen) return;
  box.removeAttribute("aria-busy");
  if (failure || !next || next.error || next.cancelled) {
    drawResilienceEvidence(ev, { notice: next?.cancelled ? "The scenario changed. Go back and run the analysis again." : "Could not load this page (" + (failure ?? next?.error ?? "no answer") + "). The previous page is still shown. Use the page controls to retry.", keepScroll: true,reading });
    return;
  }
  drawResilienceEvidence(next, { selected,keepScroll:true,reading });
}
function drawResilienceEvidence(ev, { selected = null, notice = "", keepScroll = false, reading = null } = {}) {
  const box = $("#resilienceEvidence"), keep = box.scrollTop;
  const remember=(selection=null,scroll=box.scrollTop)=>({req:{analysis_id:ev.analysis_id,candidate_id:ev.candidate_id,metric:ev.metric,page:ev.page,view:ev.view},handlers:resilienceEvidenceHandlers,selection,scroll,originView:$("main").dataset.view,originCentral:centralView()});
  renderEvidence(box, ev, { back: () => resilienceEvidenceHandlers?.back(), preview: () => {
      const saved=remember(selected);if(previewResilience(saved.req)){evidenceReturn=saved;$("#evidenceReturn").hidden=true;}
    }, selected, notice, backLabel:resilienceEvidenceHandlers?.backLabel,
    focus: (target, ctx = {}) => {
      if (!["asset", "zone", "junction", "segment", "hazard"].includes(target.kind)) return;
      // Explicit "Show on map": remember exactly where to come back to (run, candidate, measure, view, page, selection, scroll).
      evidenceReturn = remember(ctx.selection??null,ctx.scroll??0);
      focusDependency(entity(target.kind, target.kind === "junction" ? Number(target.id) : target.id));
      if($("main").dataset.view==="map")$("#evidenceReturn").hidden=false;else evidenceReturn=null;
    },
    copy: async (text) => { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } },
    page: (n) => loadEvidencePage(ev, { page: n }),
    setView: (view) => loadEvidencePage(ev, { page: 0, view }) });
  if(reading){for(const d of box.querySelectorAll("details[data-ev-section]"))d.open=reading.open.includes(d.dataset.evSection);
    box.scrollTop=reading.scroll;
    const anchor=box.querySelector(reading.anchor);if(anchor&&Number.isFinite(reading.offset))box.scrollTop+=anchor.getBoundingClientRect().top-reading.offset;
    const control=reading.control&&box.querySelector(`[data-page-control="${reading.control}"]:not(:disabled)`);(control||anchor)?.focus?.({preventScroll:true});
  }else box.scrollTop = keepScroll ? keep : 0;
}
async function backToEvidence() {
  const back = evidenceReturn; if (!back) return;
  const seq = ++evidenceSeq; $("#evidenceReturn").disabled = true;
  let ev, failure = null;
  try { ev = await resilienceEvidence(back.req); } catch (error) { failure = String(error?.message ?? error); }
  $("#evidenceReturn").disabled = false;
  if (seq !== evidenceSeq || evidenceReturn !== back) return;
  if (failure || !ev || ev.error || ev.cancelled) { setMapHint(ev?.cancelled ? "The scenario changed since this evidence was opened. Run the analysis again from Impact." : "Evidence is no longer available: " + (failure ?? ev?.error ?? "no answer") + ". Run the analysis again from Impact."); evidenceReturn = null; $("#evidenceReturn").hidden = true; return; }
  evidenceReturn = null; $("#evidenceReturn").hidden = true; mapFocus = null;
  if(workspace?.active()&&back.originCentral==="graph")showView("graph");
  showView(back.originView??"impact");
  showResilienceEvidence(ev, back.handlers, { selected: back.selection, scroll: back.scroll });
}
function showResilienceEvidence(ev, handlers, { selected = null, scroll = 0 } = {}) {
  resilienceEvidenceOpen = true; resilienceEvidenceHandlers = handlers; evidenceSeq++;
  const dialog=$("#analysisDialog");
  if($("#impactDetailsDialog").open)$("#impactDetailsDialog").close();
  $("#resilienceEvidence").hidden = false;
  drawResilienceEvidence(ev, { selected });
  if(!dialog.open)dialog.showModal();
  if (scroll) $("#resilienceEvidence").scrollTop = scroll;
  $("#resilienceEvidence").querySelector("button")?.focus({ preventScroll: true });
}
function hideResilienceEvidence(showGraph = false) {
  resilienceEvidenceOpen = false; resilienceEvidenceHandlers = null; evidenceSeq++;
  $("#resilienceEvidence").removeAttribute("aria-busy");
  $("#resilienceEvidence").hidden = true;const dialog=$("#analysisDialog");if(dialog.open)dialog.close();
}
const impactScrollers = () => [$("#panel"), $("#impactSidebar"), document.scrollingElement].filter(Boolean);
function initResilience() {
  resilienceUi = initResilienceUi({ saved: savedAnalyses, compare: compareSavedAnalyses, exportJson: exportResilience, run: runImpactAnalysis, evidence: resilienceEvidence, preview: previewResilience, activeCount: activeObstacleCount, activeActions: () => resilienceScopeNow().actions ?? [], isImpact: () => panelVisible("impact"), epoch: () => hazardEpoch,
    show: showView, showEvidence: showResilienceEvidence, hideEvidence: () => hideResilienceEvidence(false),
    scrollTop: () => impactScrollers().map((e) => e.scrollTop), restoreScroll: (v) => requestAnimationFrame(() => impactScrollers().forEach((e, i) => { e.scrollTop = v?.[i] ?? 0; })) });
  resilienceUi.render(true);
}

function defaultDependency() {
  const affected = assets.find((asset) => asset.isolated && isService(asset)) ?? assets.find((asset) => asset.isolated);
  if (affected) return entity("asset", affected.id);
  if (hazards.length) return entity("hazard", hazards[0].id);
  return entity("isolated", "");
}
function openDependency(selection) {
  dependencySelection = selection;
  dependencyPage = 0;
  showView("graph");
  $("#graphMore")?.focus({ preventScroll: true });
}

function impactGroup(id) {
  if (id === "zones") {
    const ids = census.filter((zone) => zone.junctions.some((i) => isolated[i])).map((zone) => zone.id);
    return { ids, kind: "zone", available: !!census.length };
  }
  let chosen = [];
  let available = assets.some((site) => site.access.length && (id === "buildings" ? site.building : isService(site)));
  if (id in currentServices) {
    available = !!currentServices[id];
    if (available) chosen = [...lostSiteIds(assets, normalServices[id], currentServices[id])];
  } else {
    if (id === "responders") available = responderMapped();
    if (available) chosen = assets.filter((site) => id === "responders" ? site.responseLost :
      site.isolated && (id === "buildings" ? site.building : isService(site))).map((site) => site.id);
  }
  return { ids: chosen, kind: "asset", available };
}

function focusDependency({ kind, id }) {
  let points = [];
  if(kind==="stretch"){points=(graphProjection?.stretches.get(id)?.vertices??[]).map(i=>[X[i],Y[i]]);}
  else if(kind==="rail"){const pt=railModel?.xy[Number(id)];if(pt)points=[pt];}
  else if(kind==="transport"){const site=transport?.nodes.find(n=>n.id===id);if(site)points=[[site.x,site.y]];}
  else if (kind === "asset") {
    const site = assets.find((asset) => asset.id === id);
    if (site) points = [[site.x, site.y]];
  } else if (kind === "hazard") {
    const hazard = hazards.find((entry) => entry.id === id);
    if (hazard?.curve) points = curveXY(hazard.curve).P;
    else if (hazard) {
      const [x, y] = toXY(hazard.lat, hazard.lon);
      points = [[x - hazard.r, y - hazard.r], [x + hazard.r, y + hazard.r]];
    }
  } else if (kind === "zone") {
    points = census.find((zone) => zone.id === id)?.paths.flat(2) ?? [];
  } else {
    let ids = kind === "junction" ? [nodeById.get(Number(id))] : [Number(id)];
    if (kind === "segment") {
      const [row] = q(roadRoot, { id });
      ids = row ? [nodeById.get(row.from_node), nodeById.get(row.to_node)] : [];
    }
    points = ids.filter((i) => i >= 0 && i < N).map((i) => [X[i], Y[i]]);
  }
  if (!points.length) return;
  mapFocus = { kind, id, points };
  showView("map");
  focusPoints(points, 600);
  setMapHint("Focused on the selected " + (kind === "junction" ? "road node" : kind) + ".");
  draw();
}
let segmentIndexById=new Map();
let graphLibrary,graphRenderer,graphRevision,graphProjection,graphPositions=new Map(),graphBuildToken=0,graphResult;
const roadGraph=$("#roadGraph");
let graphFallback=false,graphFallbackModel=null,graphListPage=0,graphListKind="hazard",graphListSelection=null,graphListDetailPage=0,graphListRevision=-1;
const graphKinds={hazard:"Obstacles",asset:"Buildings and services",transport:"Transport sites",exit:"Model exits",zone:"Census areas",stretch:"Roads",junction:"Road junctions",rail:"Rail nodes"};
function disposeGraphRenderer(){try{graphRenderer?.kill();}catch{}graphRenderer=null;roadGraph.replaceChildren();}
function graphListRows(kind){
  const row=(id,name,sub="")=>({kind,id,name:String(name||"Mapped element"),sub});
  if(kind==="hazard")return hazards.map(h=>row(h.id,h.label,"Modeled obstacle"));
  if(kind==="asset")return assets.map(a=>row(a.id,graphSiteLabel(a),a.isolated?"Lost exit access":String(a.kind??"Mapped site").replaceAll("_"," ")));
  if(kind==="transport")return (transport?.nodes??[]).map(n=>row(n.id,transportName(n),String(n.kind??n.mode).replaceAll("_"," ")));
  if(kind==="exit")return exits.map(e=>row(e.i,e.name==="Unnamed road"?`${e.side??""} exit`.trim():e.name,"Model exit"));
  if(kind==="zone")return census.map((z,i)=>row(z.id,"Census area "+(i+1),z.junctions.some(j=>isolated[j])?"Contains cut-off roads":"Census context"));
  if(kind==="stretch"&&graphProjection)return [...graphProjection.stretches.values()].map(s=>row(s.id,s.label||"Unnamed road",s.states.includes("closed")?"Blocked or mixed directions":"Mapped road stretch"));
  if(kind==="stretch")return Array.from({length:E},(_,k)=>({...row(segmentId(k),ename[k]||"Unnamed road",closed[k]?"Closed directed segment":"Mapped directed segment"),kind:"segment"}));
  if(kind==="junction")return g.nodes.map((n,i)=>row(n[0],dependencyTitle({kind:"junction",id:n[0]}),blk[i]?"Blocked":isolated[i]?"Lost exit access":"Road junction"));
  if(kind==="rail")return Array.from({length:railModel?.n??0},(_,i)=>row(i,"Rail node "+(i+1),"Mapped rail infrastructure"));
  return [];
}
const graphEl=(tag,text,cls)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;if(cls)e.className=cls;return e;};
function graphListButton(text,fn){const b=graphEl("button",text,"graph-list-button");b.type="button";b.onclick=fn;return b;}
function renderGraphList(){
  if(!graphFallback||resilienceEvidenceOpen)return;
  const body=$("#graphFallbackList"),detail=$("#graphFallbackDetail");
  body.hidden=!!graphListSelection;detail.hidden=!graphListSelection;
  $("#graphFallbackControls").hidden=!!graphListSelection;
  if(graphListSelection){renderGraphListDetail();return;}
  const query=$("#graphFallbackSearch").value.trim().toLowerCase(),all=graphListRows(graphListKind),rows=query?all.filter(r=>(r.name+" "+r.sub+" "+r.id).toLowerCase().includes(query)):all;
  const pages=Math.max(1,Math.ceil(rows.length/20));graphListPage=Math.max(0,Math.min(graphListPage,pages-1));
  const status=graphEl("p",rows.length?`${countText(graphListPage*20+1)}–${countText(Math.min(rows.length,(graphListPage+1)*20))} of ${countText(rows.length)} elements`:"No matching elements.","muted small");status.setAttribute("role","status");
  const list=graphEl("ul",null,"graph-list");
  for(const r of rows.slice(graphListPage*20,(graphListPage+1)*20)){const li=graphEl("li"),b=graphListButton(r.name,()=>{graphListSelection=r;graphListDetailPage=0;renderGraphList();$("#graphFallbackDetail").querySelector("button")?.focus();});b.append(graphEl("small",r.sub));li.append(b);list.append(li);}
  const prev=graphListButton("Previous",()=>{graphListPage--;renderGraphList();}),next=graphListButton("Next",()=>{graphListPage++;renderGraphList();});prev.disabled=graphListPage===0;next.disabled=graphListPage>=pages-1;
  const pager=graphEl("div",null,"graph-list-pager");pager.append(prev,graphEl("span",`Page ${graphListPage+1} of ${pages}`),next);body.replaceChildren(status,list,pager);
}
function renderGraphListDetail(){
  const d=$("#graphFallbackDetail"),s=graphListSelection;
  if(!s)return;
  const back=graphListButton("‹ Back to elements",()=>{graphListSelection=null;renderGraphList();$("#graphFallbackKind").focus();});
  d.replaceChildren(back);
  try{
    const result=s.kind==="stretch"?stretchDetails(s.id):null;
    const r=result?.result??dependencyEvidence(s.kind,s.id,graphListDetailPage);
    if(r.error){d.append(graphEl("p",r.error,"muted"));return;}
    const model=result?.model??graphDetailModel(r);
    d.append(graphEl("h3",model.title),graphEl("p",model.status));
    const dl=graphEl("dl",null,"graph-detail-rows");for(const [k,v] of model.rows){const box=graphEl("div");box.append(graphEl("dt",k),graphEl("dd",String(v)));dl.append(box);}d.append(dl);
    d.append(graphListButton("Show on map",()=>focusDependency(s)));
    // Native evidence links, plus incident relationships from the same graph projection.
    const links=(r.links??[]).map(x=>({...x,name:x.label}));
    if(s.kind==="junction"){const i=nodeById.get(Number(s.id));if(i!==undefined){const ks=new Set();for(let j=outStart[i];j<outStart[i+1];j++)ks.add(outEdge[j]);for(let j=inStart[i];j<inStart[i+1];j++)ks.add(inEdge[j]);for(const k of ks)links.push({kind:"segment",id:segmentId(k),relation:eu[k]===i?"Outgoing road":"Incoming road",name:ename[k]||"Unnamed road"});}}
    const gr=graphFallbackModel,key=visualSelectionKey(s);
    if(gr?.hasNode(key)){for(const e of gr.edges(key)){const a=gr.getEdgeAttributes(e);if(a.visualOnly)continue;const other=gr.opposite(key,e),n=gr.getNodeAttributes(other);if(n.kind&&n.entityId!=null)links.push({kind:n.kind,id:n.entityId,relation:a.relation??"Mapped relationship",name:n.label??dependencyTitle({kind:n.kind,id:n.entityId})});}}
    const unique=[...new Map(links.map(x=>[x.kind+":"+x.id+":"+x.relation,x])).values()];
    d.append(graphEl("h3","Connected elements"));const list=graphEl("ul",null,"graph-list");for(const x of unique){const li=graphEl("li");const b=graphListButton(x.name??x.label??"Mapped element",()=>{graphListSelection={kind:x.kind,id:x.id};graphListDetailPage=0;renderGraphList();});b.append(graphEl("small",x.relation));li.append(b);list.append(li);}d.append(list);
    if(!unique.length)d.append(graphEl("p","No relationships returned for this element.","muted small"));
    if((r.paginated_total??0)>(r.page_size??20)){const prev=graphListButton("Previous relationships",()=>{graphListDetailPage--;renderGraphListDetail();}),next=graphListButton("More relationships",()=>{graphListDetailPage++;renderGraphListDetail();});prev.disabled=graphListDetailPage===0;next.disabled=(graphListDetailPage+1)*r.page_size>=r.paginated_total;d.append(prev,next);}
    const info=graphEl("details");info.append(graphEl("summary","Sources and technical details"));for(const note of r.notes??[])info.append(graphEl("p",note,"small muted"));info.append(graphEl("pre",JSON.stringify(r.evidence??[],null,2)));d.append(info);
  }catch(e){d.append(graphEl("p","Relationships could not be loaded. Return to the list and retry.","muted"));}
}
function useGraphFallback(graph=null){
  if(graph)graphFallbackModel=graph;disposeGraphRenderer();graphFallback=true;
  $("#graphView").classList.add("graph-list-mode");$("#graphLoading").hidden=true;$("#graphFallback").hidden=false;$("#dependencyGraph").hidden=true;
  if(graphListRevision!==scenarioRevision){graphListRevision=scenarioRevision;graphListPage=0;graphListSelection=null;graphListDetailPage=0;}
  if(graphListKind==="hazard"&&!hazards.length)graphListKind=(transport?.nodes?.length?"transport":"asset");$("#graphFallbackKind").value=graphListKind;renderGraphList();
}
function resetGraphFallback(){graphFallback=false;graphFallbackModel=null;graphListPage=0;graphListSelection=null;graphListRevision=-1;$("#graphView").classList.remove("graph-list-mode");$("#graphFallback").hidden=true;}
function retryGraph(){resetGraphFallback();updateRelationCanvas();}
function relationInformation(){
 return {scope:"Topology-preserving visual contraction of mapped roads, with rail nodes, rail segments, station transfers, site access, hazards, census and exit relationships.",
   road_nodes:N,directed_road_segments:E,active_obstacles:hazards.length,mapped_sites:assets.length,census_areas:census.length,
   model_exits:exits.length,rail_nodes:railModel?.n??0,rail_segments:railModel?.edges.length??0,rail_alternative:railSummary(),selected:dependencySelection??null,selected_stretch:dependencySelection?.kind==="stretch"&&graphRevision===scenarioRevision?stretchDetails(dependencySelection.id)?.model??null:null,
   ...(graphRevision===scenarioRevision&&graphRenderer?{displayed_nodes:graphRenderer.getGraph().order,displayed_relationships:graphRenderer.getGraph().size,retained_road_junctions:graphProjection.keep.reduce((a,b)=>a+b,0),represented_directed_segments:graphProjection.originalEdges,road_stretches:graphProjection.stretches.size}:{})};
}
async function updateRelationCanvas(){
 if(centralView()!=="graph")return;
 if(resilienceEvidenceOpen)return;
 if(graphFallback){if(graphListRevision!==scenarioRevision){graphFallbackModel=null;graphProjection=undefined;graphRevision=undefined;useGraphFallback();}return;}
 if(graphRenderer&&graphRevision===scenarioRevision){try{graphRenderer.refresh();}catch{useGraphFallback(graphRenderer?.getGraph());}return;}
 const token=++graphBuildToken;$("#graphLoading").hidden=false;$("#graphLoading").textContent="Loading graph…";
 try {
  graphLibrary??=await import("./vendor/graph/sigma.js");
  if(token!==graphBuildToken||centralView()!=="graph")return;
  const {Sigma,MultiDirectedGraph,EdgeArrowProgram}=graphLibrary;
  const hazardJunctions=new Map(),hazardRiskJunctions=new Map();
  for(const {id,i,core} of q("MATCH (h:Hazard)-[r:AFFECTS]->(j:Junction) RETURN h.id AS id, j.i AS i, r.core AS core")){
   const map=core?hazardJunctions:hazardRiskJunctions;if(!map.has(id))map.set(id,[]);map.get(id).push(i);
  }
  const oldSelection=dependencySelection?.kind==="stretch"?graphProjection?.stretches.get(dependencySelection.id):null;
  const routeMembership=Array.from({length:E},()=>[]);
  for(let i=0;i<roadOptions.length;i++)for(const k of roadOptions[i].ks)routeMembership[k].push("road-"+(i+1));
  for(const s of railAlternative?.steps??[])if(s.mode==="road"&&!routeMembership[s.k].includes("rail"))routeMembership[s.k].push("rail");
  const {graph,projection}=buildTerritoryGraph(new MultiDirectedGraph(),{
    nodes:g.nodes,X,Y,from:eu,to:ev,edgeId:segmentId,roadName:ename,highway:hwIdx,blocked:blk,closed,isolated,
    routeMembership,origin,dest,assets,transport:transport?.nodes??[],transportStates:transportEval?.nodes??[],rail:railModel,railBlocked:transportEval?.blockedEdges,railHazards:transportEval?.hazardEdges,railRoute:railAlternative,census,exits,hazards,hazardJunctions,hazardRiskJunctions,project:toXY
  });
  graphProjection=projection;graphFallbackModel=graph;
  segmentIndexById=new Map(Array.from({length:E},(_,k)=>[segmentId(k),k]));
  if(oldSelection){const sid=projection.edgeToStretch[oldSelection.edgeIndexes[0]];dependencySelection=sid?entity("stretch",sid):null;renderedDependency=undefined;}
  // The graph data is available even when a graphics context is not.
  const probe=document.createElement("canvas");let gl=null;try{gl=probe.getContext("webgl2");}catch{}
  if(!gl){graphRevision=scenarioRevision;useGraphFallback(graph);return;}
  gl.getExtension?.("WEBGL_lose_context")?.loseContext?.();
  graphPositions=relaxTerritoryGraph(graph,graphPositions);
  if(graphRenderer){graphRenderer.setGraph(graph);}
  else{
   graphRenderer=new Sigma(graph,roadGraph,{allowInvalidContainer:true,renderLabels:true,labelColor:{color:"#e5edf6"},labelSize:12,
    labelRenderedSizeThreshold:5,labelDensity:.32,labelGridCellSize:100,defaultDrawNodeHover:()=>{},
    enableCameraRotation:false,minCameraRatio:.0015,maxCameraRatio:2,minEdgeThickness:.3,stagePadding:22,
    zoomToSizeRatioFunction:ratio=>Math.sqrt(Math.max(.12,ratio)),
    zIndex:true,defaultEdgeType:"line",edgeProgramClasses:{arrow:EdgeArrowProgram},enableEdgeEvents:true,
    nodeReducer:(key,data)=>{const s=dependencySelection;return s&&key===visualSelectionKey(s)?{...data,size:Math.max(data.size,5),forceLabel:true,zIndex:9}:data;},
    edgeReducer:(key,data)=>{const s=dependencySelection,gr=graphRenderer?.getGraph();if(!s||!gr)return data;const k=visualSelectionKey(s);
     return (gr.hasNode(k)&&gr.hasExtremity(key,k))||(data.kind==="stretch"&&graphNodeKey("stretch",data.entityId)===k)?{...data,size:Math.max(data.size,1.8),zIndex:Math.max(data.zIndex??0,5)+(data.routeIds?.length?4:0)}:data;}
   });
   graphRenderer.on("clickNode",({node})=>{const n=graphRenderer.getGraph().getNodeAttributes(node);selectGraphEntity(entity(n.kind,n.entityId));});
   graphRenderer.on("clickEdge",({edge,event})=>{const near=nearGraphSelection(event);if(near){selectGraphEntity(near);return;}const gr=graphRenderer.getGraph(),e=gr.getEdgeAttributes(edge);if(e.kind)selectGraphEntity(entity(e.kind,e.entityId));else{const n=gr.getNodeAttributes(gr.source(edge));selectGraphEntity(entity(n.kind,n.entityId));}});
   graphRenderer.on("clickStage",({event})=>selectGraphEntity(nearGraphSelection(event)));
  }
  graphRevision=scenarioRevision;$("#graphLoading").hidden=true;
  renderDependencies();
 }catch(error){if(token!==graphBuildToken||centralView()!=="graph")return;useGraphFallback(graphFallbackModel);}
}
const countText=v=>Number(v??0).toLocaleString();
function visualSelectionKey(s){
 if(s.kind==="junction"){
  const i=nodeById.get(Number(s.id)),sid=graphProjection?.nodeToStretch.get(i);
  if(sid)return graphNodeKey("stretch",sid);
 }
 if(s.kind==="segment"&&graphProjection){
  const k=segmentIndexById.get(s.id),sid=graphProjection.edgeToStretch[k];
  if(sid)return graphNodeKey("stretch",sid);
 }
 return graphNodeKey(s.kind,s.id);
}
function nearGraphSelection(event){
 if(!graphRenderer||!event)return null;
 const touch=event.original?.type?.startsWith("touch")||event.original?.pointerType==="touch"||event.original?.sourceCapabilities?.firesTouchEvents||matchMedia("(pointer: coarse)").matches;
 const radius=touch?22:8,gr=graphRenderer.getGraph();
 const candidates=[];
 gr.forEachNode((key)=>{
  const n=graphRenderer.getNodeDisplayData(key);if(!n||n.hidden)return;
  const pos=graphRenderer.framedGraphToViewport(n);
  if(Math.abs(pos.x-event.x)<=radius&&Math.abs(pos.y-event.y)<=radius)candidates.push({key,...pos});
 });
 const key=nearestGraphNode(candidates,event.x,event.y,radius);
 if(key==null)return null;const n=gr.getNodeAttributes(key);return entity(n.kind,n.entityId);
}
function stretchDetails(id){
 const s=graphProjection?.stretches.get(id);
 if(!s)return null;
 const paths=s.paths.map(path=>({state:graphProjection.state(path[0]),route_ids:graphProjection.routeIds(path[0]),segments:path.map(segmentId),length_m:path.reduce((n,k)=>n+elen[k],0),travel_seconds:path.reduce((n,k)=>n+etime[k],0),from_node:g.nodes[eu[path[0]]][0],to_node:g.nodes[ev[path.at(-1)]][0]}));
 const labels={closed:"Closed",current:"On route 1",road2:"On route 2",road3:"On route 3",railCurrent:"On the road–rail route",isolated:"Cut off: no road out",road:"Open"};
 const routeIds=[...new Set(paths.flatMap(p=>p.route_ids))],routeNames=routeIds.map(id=>id==="rail"?"Rail route": "Route "+id.slice(-1));
 const status=s.states.includes("closed")?(s.states.length===1?"Closed":"Closed in one direction"):routeNames.length?"On "+routeNames.join(" + ").replace(/Route/g,"route"):s.states.length===1?labels[s.states[0]]:"Different states by direction";
 const length=paths.length?Math.max(...paths.map(p=>p.length_m)):0;
 const blockerNames=hazards.filter(h=>h.ks.some(k=>graphProjection.edgeToStretch[k]===id)).map(h=>h.label);
 const rows=[["Length",length>=1000?(length/1000).toFixed(2)+" km":Math.round(length)+" m"],["Direction",paths.some(p=>p.from_node===p.to_node)?"Loop / same endpoint":new Set(paths.map(p=>String(p.from_node)+":"+String(p.to_node))).size===1?(paths.length===1?"One-way":"Parallel connections, one direction"):(paths.length===2?"Both directions":"Multiple directed connections")],["Shown routes",routeNames.join(" · ")||"None"]];
 if(blockerNames.length)rows.push(["Blocked by",blockerNames.join(" · ")]);
 if(s.states.length>1)rows.push(["By direction",s.states.map(x=>labels[x]).join(" · ")]);
 return {model:{title:s.label,type:"Road stretch",status,rows,extra:""},result:{notes:["Simplified drawing of this road; all calculations use the full road graph in Relate."],evidence:[{source:"Relate ROAD projection / mapped road dataset",paths,original_junctions:s.vertices.map(i=>g.nodes[i][0])}],baseline_path:null}};
}

function graphDetailModel(result){
 const root=result.entity,kind=root.kind;
 let title=dependencyTitle(root),type={hazard:"Obstacle",asset:"Mapped site",segment:"Road",junction:"Road junction",zone:"Census area",exit:"Road out of the study area",transport:"Transport site",rail:"Rail node"}[kind]??"Element";
 let status="",rows=[],extra="";
 const add=(label,value)=>rows.push([label,value]);
 if(kind==="hazard"){
  const hz=hazards.find(h=>h.id===root.id),ks=[...new Set((hz?.ks??[]).filter(k=>k>=0))];
  const c=closedRoad(ks),base=new Set(baseline?.reachable?baseline.ks:[]);
  status=kmText(c.m)+" of road closed · "+countText(c.streets.length)+" street"+(c.streets.length===1?"":"s");
  add("Road closed",kmText(c.m));add("Streets affected",countText(c.streets.length));
  if(c.unnamed_m)add("Roads without a mapped name",kmText(c.unnamed_m));
  add("Usual fastest way out (no obstacles)",baseline?.reachable?(ks.some(k=>base.has(k))?"Passes through this obstacle":"Does not pass through this obstacle"):"Set a position to check");
  if(c.streets.length)extra='<h3>Closed streets</h3><p>'+c.streets.map(st=>esc(st.name)+' <span class="muted">'+kmText(st.m)+'</span>').join(" · ")+'</p>';
  extra+='<p class="muted small">Whole road stretches between junctions that touch the obstacle are closed. Each stretch is counted once, whatever the direction of travel.</p>';
 }else if(kind==="asset"){
  type=(root.category??"Mapped site").replaceAll("_"," ");
  status=root.exit_access??"Access not evaluated";
  add("Road out of the study area",root.exit_access??"Not evaluated");add("Responder access",root.responder_access??"Not evaluated");
  for(const n of result.notes.filter(n=>n.includes("Lost road access to mapped")))add("Essential services",n.replace(/^Simulation · /,""));
  const site=assets.find(x=>x.id===root.id);if(site){
   const names=new Set();for(const {i} of site.access)for(let p=outStart[i];p<outStart[i+1];p++){const name=ename[outEdge[p]];if(name)names.add(name);}
   add("Connected roads",names.size?[...names].join(" · "):site.access.length?"Unnamed road":"No mapped road link");
  }
 }else if(kind==="rail"){
  status=root.blocked?"No open through-line segment":"Mapped rail infrastructure";
  add("Study-area boundary",root.boundary?"Yes":"No");
  add("Theoretical route",railAlternative?.steps.some(s=>s.mode==="rail"&&[s.from,s.to].includes(Number(root.id)))?"Yes":"No");
  add("Service status","Unknown");extra='<p class="muted small">'+esc(TRANSPORT_NOTICE)+'</p>';
 }else if(kind==="transport"){
  type=(KIND_LABEL[root.category]??"Transport site");
  const st=transportEval?.nodes.find(n=>n.id===root.id);
  status=st?STATUS_LABEL[st.status]:"Not evaluated";
  add("Mode",MODE_LABEL[root.mode]??root.mode);add("Inside a modeled hazard",root.exposed?"Yes":"No");
  add("Road access from your position",{reachable:"Found",unreachable:"Not found",blocked:"Blocked",no_link:"No modeled road link",not_evaluated:"Set a position"}[root.road_access]??root.road_access);
  if(root.road_minutes>=0)add("Travel time by road",root.road_minutes.toFixed(1)+" min");
  if(root.mode==="rail")add("Rail line to study-area boundary",{yes:"Continuous",no:"Interrupted","not-on-through-line":"Not on a mapped through line"}[root.rail_continues]??"n/a");
  add("Service status","Unknown (not in the data)");
  extra='<p class="muted small">'+esc(TRANSPORT_NOTICE)+'</p>';
 }else if(kind==="segment"){
  status=root.blocked?"Blocked":"Open in the model";
  add("Current route",route?.reachable?(route.ks.some(k=>segmentId(k)===root.id)?"Uses this road":"Does not use this road"):"Set a position to check");
  add("Usual fastest way out (no obstacles)",baseline?.reachable?(baseline.ks.some(k=>segmentId(k)===root.id)?"Uses this road":"Does not use this road"):"Set a position to check");
  const names=result.links.filter(x=>x.relation==="Blocked by").map(x=>x.label);if(names.length)add("Blocked by",[...new Set(names)].join(" · "));
 }else if(kind==="exit"){
  const e=ranked.find(e=>e.i===Number(root.id));status=origin<0?"Access not evaluated":e?.reachable?"Reachable from your position":"No modeled route";
  add("Travel time",e?.reachable?(e.time/60).toFixed(1)+" min":origin<0?"Not evaluated":"No route");
  add("Current route",route?.reachable&&route.t===Number(root.id)?"Selected exit":"Not selected");
 }else if(kind==="zone"){
  status=countText(result.paginated_total)+" road junctions cut off from the roads out";
  add("Residents in whole area",root.population==null?"Unavailable":countText(root.population));add("Reference year",root.year??"Unavailable");
  extra='<p class="muted small">Whole-area population, not people isolated.</p>';
 }else if(kind==="junction"){
  const i=nodeById.get(Number(root.id));
  status=root.blocked?"Blocked":root.isolated?"Cut off: no road out of the study area":currentReach[i]?"Road out of the study area available":"No road out, even without obstacles";
  add("Current route",route?.reachable&&route.nodes.includes(i)?"Yes":"No");
  add("Responder access",responderMapped()?(currentResponse[i]?"Reachable":"Not reachable"):"Unavailable");
  const names=result.links.filter(x=>x.relation==="Blocked by").map(x=>x.label);if(names.length)add("Blocked by",[...new Set(names)].join(" · "));
 }else status=result.notes[0]??"";
 return {title,type,status,rows,extra};
}
function renderDependencies(){
 if(graphFallback){$("#dependencyGraph").hidden=true;return;}
 const tip=$("#dependencyGraph"),s=dependencySelection,state=JSON.stringify([scenarioRevision,s?.kind,s?.id]);
 if(renderedDependency===state)return;renderedDependency=state;
 tip.hidden=!s;tip.dataset.kind=s?.kind??"overview";
 if(!s){graphResult=null;return;}
 if(s.kind==="stretch"&&graphRevision!==scenarioRevision){tip.hidden=true;renderedDependency=undefined;return;}
 if(s.kind==="stretch")graphResult=stretchDetails(s.id);
 else{const result=dependencyEvidence(s.kind,s.id);graphResult=result.error?null:{result,model:graphDetailModel(result)};}
 if(!graphResult){$("#graphTipContent").textContent="Element unavailable.";$("#graphMore").hidden=true;return;}
 const m=graphResult.model;
 $("#graphMore").hidden=false;
 $("#graphTipContent").innerHTML='<p class="muted small">'+esc(m.type)+'</p><strong>'+esc(m.title)+'</strong><p>'+esc(m.status)+'</p>';
}
function showGraphDetails(){
 if(!graphResult)return;const {model:m,result}=graphResult;
 $("#graphDetailType").textContent=m.type;$("#graphDetailTitle").textContent=m.title;
 $("#graphDetailContent").innerHTML='<p class="graph-status">'+esc(m.status)+'</p><dl class="graph-detail-rows">'+m.rows.map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join("")+'</dl>'+m.extra;
 $("#graphEvidenceContent").innerHTML='<h3 class="graph-section">Source &amp; limitations</h3><ul class="graph-notes">'+result.notes.map((n)=>'<li>'+esc(n)+'</li>').join("")+'</ul><p class="muted small">Relationships shown are mapped or stored relationships; geometric proximity alone is never presented as a dependency.</p><details class="graph-technical"><summary>Technical details (queries and JSON)</summary><pre>'+esc(JSON.stringify({evidence:result.evidence,baseline_path:result.baseline_path},null,2))+'</pre></details>';
 const conn=$("#graphConnected");conn.replaceChildren();
 const links=result.links??[];if(links.length){conn.append(graphEl("h3","Connected elements"));const list=graphEl("ul",null,"graph-list");for(const x of links){const li=graphEl("li"),b=graphListButton(x.label??dependencyTitle(x),()=>{$("#graphDetails").close();selectGraphEntity(entity(x.kind,x.id));showGraphDetails();});b.append(graphEl("small",x.relation));li.append(b);list.append(li);}conn.append(list);}
 $("#graphDetails details").open=false;$("#graphDetails").showModal();
}
function clearAnalysisPreview({ restoreView = true } = {}) {
  const preview = restorationPreview;
  restorationPreview = null;
  $("#mapPreview").hidden = true;
  $("#stage").classList.toggle("is-previewing", false);
  if (preview?.mapView && restoreView) view = preview.mapView;
  if (preview && centralView() === "map") draw();
}
function showAnalysisPreview(preview) {
  const returnView = $("main").dataset.view, returnCentral=centralView();
  clearAnalysisPreview();
  showView("map");
  restorationPreview = { ...preview, returnView, returnCentral, revision: scenarioRevision, mapView: { ...view } };
  const endpoints = preview.edges.flatMap((k) => [eu[k], ev[k]]);
  endpoints.push(...(preview.affectedJunctions ?? []), ...(preview.memberNodes ?? []));
  for (const zone of preview.memberZones ?? []) for (const i of zone.junctions) endpoints.push(i);
  if (preview.action.lat !== undefined) endpoints.push(nearestTo(preview.action.lat, preview.action.lon));
  if (preview.site) endpoints.push(nearestTo(preview.site.lat, preview.site.lon));
  if (preview.path) endpoints.push(...preview.path.nodes);
  focusOn(endpoints, 600);
  $("#mapPreviewLabel").textContent = "Hypothetical · " + preview.action.label;
  $("#mapPreviewKey").textContent = preview.interaction
    ? "Orange: both obstacles active and modeled affected members. Amber: mixed direction. No alternative-state path shown."
    : preview.closing ? "Orange: newly closed segments and affected sites"
    : preview.mixed ? "Mint: restored access · orange: still closed · amber: mixed direction" : "Mint: restored access · orange: segments still closed";
  $("#mapPreview").hidden = false;
  $("#stage").classList.toggle("is-previewing", true);
  draw();
}
function drawMapFocus() {
  if (!mapFocus || restorationPreview) return;
  const { kind, id, points } = mapFocus;
  ctx.save();
  ctx.strokeStyle = "#f4fbff";
  ctx.lineWidth = 3;
  ctx.shadowColor = "#0b1118";
  ctx.shadowBlur = 4;
  ctx.beginPath();
  const outline = (points) => {
    points.forEach(([x, y], i) => { if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
  };
  if (kind === "zone") {
    for (const polygon of census.find((zone) => zone.id === id)?.paths ?? []) {
      for (const ring of polygon) { outline(ring.map(toScreen)); ctx.closePath(); }
    }
  } else if (kind === "segment") {
    outline(points.map(toScreen));
  } else if (kind === "hazard") {
    const hazard = hazards.find((entry) => entry.id === id);
    if (hazard?.curve) {
      outline(points.map(toScreen));
      ctx.closePath();
    } else if (hazard) {
      const [x, y] = hazardMarkerPoint(hazard);
      ctx.arc(x, y, Math.max(17, hazard.r * view.s), 0, Math.PI * 2);
    }
  } else {
    const [x, y] = toScreen(points[0]);
    ctx.arc(x, y, 10, 0, Math.PI * 2);
  }
  ctx.stroke();
  ctx.restore();
}

function drawAnalysisPreview() {
  if (!restorationPreview?.edges || restorationPreview.revision !== scenarioRevision) return;
  const { action, edges, path, sites, site, reopened, closing, mixed, physicalOpen, affectedJunctions, memberNodes, memberZones, variant } = restorationPreview;
  const color = closing ? "#ffb36b" : "#47e9bc";
  const physical = (arcs) => [...new Set(arcs.map((k) => edgeSeg[k]))];
  const open = physicalOpen ?? new Set(physical(reopened ?? []));
  const closedSegments = physical(edges).filter((segment) => !open.has(segment) && !mixed?.has(segment));
  lines(physical(edges), "#14242f", 7);
  lines(closedSegments, "#ffb36b", 3, [5, 4]);
  lines([...open], color, 3, [5, 4]);
  if (mixed?.size) lines([...mixed], "#ffc857", 4, [2, 3]);
  if (path) {
    ctx.beginPath();
    path.nodes.forEach((i, j) => j ? ctx.lineTo(px(i), py(i)) : ctx.moveTo(px(i), py(i)));
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
  }
  if (!edges.length && action.lat !== undefined) {
    const [x, y] = toScreen(toXY(action.lat, action.lon));
    ctx.beginPath(); ctx.arc(x, y, 16, 0, 7); ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.stroke();
  }
  for (const i of affectedJunctions ?? []) { ctx.beginPath(); ctx.arc(px(i), py(i), 9, 0, 7); ctx.strokeStyle = variant?.B[i] ? "#ffb36b" : "#47e9bc"; ctx.lineWidth = 3; ctx.stroke(); }
  for (const i of memberNodes ?? []) { ctx.beginPath(); ctx.arc(px(i), py(i), 5, 0, 7); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke(); }
  for (const z of memberZones ?? []) { ctx.beginPath(); for (const polygon of z.paths ?? []) for (const ring of polygon) { ring.forEach((point,j) => { const [x,y] = toScreen(point); if(j)ctx.lineTo(x,y);else ctx.moveTo(x,y); }); ctx.closePath(); } ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke(); }
  for (const asset of assets) {
    if (!sites?.has(asset.id) && site?.id !== asset.id) continue;
    const [x, y] = toScreen([asset.x, asset.y]);
    ctx.beginPath(); ctx.arc(x, y, 5, 0, 7); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
  }
}
function interventionLabel(action) {
  return action.kind === "road" ? "Remove road closure · " + action.label.replace(/^Closed: /, "")
    : action.kind === "junction" ? "Remove junction closure · " + action.label
    : "Remove area obstacle · " + action.label;
}

// Contextual map previews come only from an executed, current assistant analysis.
// Schematic geometry for the chat, derived from the exact current route model.
function assistantMapSnapshot(){
  const sample=points=>{const stride=Math.max(1,Math.ceil(points.length/180));return points.filter((_,i)=>i%stride===0||i===points.length-1).map(q=>[q[0],q[1]]);};
  const paths=roadOptions.map((r,i)=>({id:"road-"+(i+1),mode:"road",points:sample(r.nodes.map(n=>[X[n],Y[n]]))}));
  if(railAlternative){
    const legs=[];
    for(const step of railAlternative.steps){
      let leg=legs.at(-1);if(!leg||leg.mode!==step.mode){leg={id:"rail",mode:step.mode,points:[]};legs.push(leg);}
      const pts=step.mode==="road"?[[X[eu[step.k]],Y[eu[step.k]]],[X[ev[step.k]],Y[ev[step.k]]]]:step.points;
      leg.points.push(...(leg.points.length?pts.slice(1):pts));
    }
    paths.push(...legs.map(l=>({...l,points:sample(l.points)})));
  }else if(!route?.reachable&&exposureRoute)paths.push({id:"blocked",mode:"blocked",points:sample(exposureRoute.nodes.map(n=>[X[n],Y[n]]))});
  const shapes=hazards.filter(h=>isAreaHazard(h.kind)||h.kind==="smoke").slice(0,30).map(h=>{
    const [x,y]=toXY(h.lat,h.lon);
    return {kind:h.secondary&&h.kind!=="smoke"?"damage":h.kind,points:h.curve?sample(curveXY(h.curve).P):Array.from({length:36},(_,i)=>[x+h.r*Math.cos(i*Math.PI/18),y+h.r*Math.sin(i*Math.PI/18)])};
  });
  return {paths,hazards:shapes,origin:origin>=0?[X[origin],Y[origin]]:null};
}
let assistantEvidenceSeq=0;
async function openAssistantEvidence(action,revision,onReturn){
  if(revision!==scenarioRevision||!panelVisible("assistant"))return "Result expired · Run again";
  const seq=++assistantEvidenceSeq, ev=await resilienceEvidence({analysis_id:action.analysis_id,candidate_id:action.candidate_id,metric:action.metric});
  if(seq!==assistantEvidenceSeq||revision!==scenarioRevision||!panelVisible("assistant"))return "Result expired · Run again";
  if(ev?.error||ev?.cancelled||!ev?.available)return "Evidence unavailable · Run again";
  const scroll=$("#aiThread").scrollTop;
  showResilienceEvidence(ev,{back:()=>{hideResilienceEvidence(false);showView("assistant");$("#aiThread").scrollTop=scroll;onReturn?.();},backLabel:"Back to Assistant"});return true;
}
function previewAssistantAction(action,revision){
  if(revision!==scenarioRevision||!panelVisible("assistant"))return false;
  if(action.kind==="map"){showView("map");return true;}
  if(action.kind==="resilience_preview")return previewResilience({analysis_id:action.analysis_id,candidate_id:action.candidate_id,metric:action.metric});
  if(action.kind==="remove"){
    const snapshot=analysisSnapshot(),candidate=snapshot.candidates.find(a=>a.id===action.id);
    const result=snapshot.results.get(action.id);
    if(!candidate||!result)return false;
    const report=restorationDetail(result),site=assets.find(a=>a.id===report.witness_asset);
    showAnalysisPreview({action:{...candidate,label:interventionLabel(candidate)},edges:result.candidateEdges,reopened:result.reopenedEdges,path:report.witness&&{...report.witness,nodes:result.witnessNodes},site,sites:new Set(result.recovered)});
    return true;
  }
  if(action.kind==="close"){
    const groups=roadGroups(),edges=groups.get(action.road);
    if(!edges)return false;
    const ks=[...edges],sets=variantSets({extraKs:ks}),after=effectsOf(sets.B,sets.C);
    showAnalysisPreview({action:{label:"Close "+action.road},edges:ks,closing:true,sites:new Set(only(after._lostAll,analysisSnapshot().current._lostAll))});
    return true;
  }
  return false;
}
function exitAccessByArea(){return {...scope(),...rankExitAccess({N,exits,blk,closed,eu,inStart,inEdge,outStart,outEdge,etime,ename,normalReach,X,Y,Heap})};}
async function rankCriticalRoads(signal){
  const revision=scenarioRevision,groups=roadGroups(),results=[];
  for(const [name,edges] of groups){
    if(signal?.aborted||revision!==scenarioRevision)return {cancelled:true};
    results.push(closureImpact(name,edges));
    if(results.length%12===0)await sleep(0);
  }
  results.sort((a,b)=>b.additional_isolated_junctions-a.additional_isolated_junctions||a.road.localeCompare(b.road));
  return {...scope(),tested:results.length,results:results.slice(0,5),method:"Each candidate closes one contiguous mapped road stretch; other obstacles remain active."};
}
function openImpactDetails(kind){
  const dialog=$("#impactDetailsDialog"),titles={territory:"Territorial impact",mobility:"Remaining connections",analysis:"Analysis tools & history"};
  if(!Object.hasOwn(titles,kind)||resilienceEvidenceOpen)return;
  for(const panel of dialog.querySelectorAll("[data-impact-detail]"))panel.hidden=panel.dataset.impactDetail!==kind;
  $("#impactDetailsTitle").textContent=titles[kind];
  if(!dialog.open){dialog.querySelector(".impact-dialog-body").scrollTop=0;dialog.showModal();}
  $("#closeImpactDetails").focus({preventScroll:true});
}
function initAnalysisControls(){
  document.querySelectorAll("[data-impact-panel]").forEach(b=>b.onclick=()=>openImpactDetails(b.dataset.impactPanel));
  $("#closeImpactDetails").onclick=()=>$("#impactDetailsDialog").close();
  $("#inspectHazard").onclick=()=>openDependency(entity("hazard",selectedHazardId));
  $("#evidenceReturn").onclick=()=>backToEvidence();
  $("#analysisDialog").addEventListener("cancel",e=>{e.preventDefault();resilienceEvidenceHandlers?.back?.();});
  $("#closePreview").onclick=()=>{const returnView=restorationPreview?.returnView??"assistant",returnCentral=restorationPreview?.returnCentral;clearAnalysisPreview();if(evidenceReturn){backToEvidence();return;}if(workspace?.active()&&returnCentral==="graph")showView("graph");showView(returnView);};
}

/* ---------- UI panel ---------- */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const mins = (s) => (s / 60).toFixed(1);
let secondaryImpactEpoch=-1,secondaryImpactComparison=null;
function currentFloodComparison(){if(secondaryImpactEpoch!==hazardEpoch){secondaryImpactEpoch=hazardEpoch;secondaryImpactComparison=hazards.some(h=>h.secondary&&h.secondary.type!=="smoke")?compareFloodPhases():null;}return secondaryImpactComparison;}
function renderSecondaryImpact(info){
  const box=$("#secondaryImpact"),effects=info.secondary_effects?.effects??[],comparison=currentFloodComparison(),smoke=effects.filter(h=>h.type==="smoke");
  box.hidden=!effects.length;if(box.hidden){box.innerHTML="";return;}
  let content=smoke.length?'<p class="impact-secondary">'+(smoke.length===1?'1 modeled smoke footprint':smoke.length+' modeled smoke footprints')+'. Exposure changes route weighting, not hard accessibility or free-flow time.</p>':"";
  if(comparison?.phases){const rows=comparison.phases,hasBuildings=rows.every(p=>p.buildings_lost!==null),values=rows.map(p=>hasBuildings?p.buildings_lost:p.effects.isolated_junctions),max=Math.max(1,...values);content+='<h3>After the water recedes</h3><p class="muted small">'+(hasBuildings?"Mapped buildings without baseline road access":"Newly isolated road nodes")+' · other obstacles unchanged</p>'+rows.map((p,i)=>'<div class="secondary-phase"><div><span>'+esc(p.phase)+'</span><strong>'+values[i].toLocaleString()+'</strong></div><div class="impact-loss-track"><i style="width:'+(100*values[i]/max)+'%"></i></div></div>').join("")+'<p class="muted small">Hypothetical repair states; no duration or physical failure predicted.</p>';}
  box.innerHTML=content;
}
function panel() {
  $("#clearEditorHazards").disabled=hazards.length===0;
  const info=scenarioInformation(),m=info.mobility,t=info.territorial;
  renderSecondaryImpact(info);
  const fields={buildings:"buildingImpact",services:"serviceImpact",responders:"responderImpact",zones:"zoneImpact"};
  for(const [key,id] of Object.entries(fields)){
    const metric=t[key],el=$("#"+id);
    el.textContent=metric.value==null?"—":metric.value.toLocaleString();
    el.dataset.loss=String(metric.value>0);
    el.dataset.availability=metric.availability;
    el.setAttribute("aria-label",metric.value==null?"Unavailable":String(metric.value));
  }
  const knownZero=Object.keys(fields).every(id=>t[id].value===0);
  $("#siteMetrics").classList.toggle("no-loss",knownZero);
  $("#noSiteImpact").hidden=!knownZero;
  const lossKeys=Object.keys(fields).filter(k=>t[k].value>0),unknown=Object.keys(fields).some(k=>t[k].value==null);
  $("#impactConclusion").textContent=t.buildings.value>0?"Some mapped buildings can no longer leave the study area by road.":t.services.value>0?"Some mapped service sites can no longer leave the study area by road.":t.responders.value>0?"Mapped responders can no longer reach some sites.":t.zones.value>0?"Road junctions lose access in affected census areas.":knownZero?"No new access loss under the measured indicators.":unknown?"No loss found in the available indicators; some data are unavailable.":"Review the measured territorial changes below.";
  $("#impactContext").textContent=`${activeObstacleCount()} active obstacle${activeObstacleCount()===1?"":"s"} · compared with unobstructed network`;
  const primary=[["buildings","mapped buildings are cut off: no road out of the study area"],["services","mapped service sites are cut off: no road out of the study area"],["responders","mapped sites lose access from responders"],["zones","census areas contain newly isolated roads"]].find(([id])=>t[id].value>0);
  const finding=$("#impactFinding");
  finding.innerHTML=primary?`<p class="impact-big"><strong>${t[primary[0]].value.toLocaleString()}</strong> ${esc(primary[1])}.</p>`:unknown?'<p class="impact-big impact-plain">No measured territorial losses found.</p>':'<p class="impact-big impact-plain">No new territorial access loss.</p>';
  if(primary&&primary[0]==="buildings"&&t.services.value>0)finding.innerHTML+='<p class="impact-secondary">'+t.services.value.toLocaleString()+' mapped service sites are also cut off.</p>';
  if(primary&&(primary[0]==="buildings"||primary[0]==="services"))finding.innerHTML+='<p class="muted small">Road out: a road that leaves the study area (a model exit, not an official shelter).</p>';
  if(unknown)finding.innerHTML+='<p class="muted small">Some indicators are unavailable.</p>';
  const serviceRows=Object.entries(info.essential_access).filter(([id,v])=>v.value>0);
  const SERVICE_NAME={healthcare:"healthcare",food:"food",fuel:"fuel"};
  $("#impactServiceSummary").innerHTML=serviceRows.length?'<h3>Essential services out of reach</h3>'+serviceRows.map(([id,v])=>{const pct=v.baseline_sites?Math.min(100,100*v.value/v.baseline_sites):0,svc=SERVICE_NAME[id]??id,n=v.mapped_targets;return '<div class="impact-service-row"><div><span>'+esc(id[0].toUpperCase()+id.slice(1))+'</span><strong>'+v.value.toLocaleString()+' places</strong></div><div class="impact-loss-track" role="img" aria-label="'+v.value+' of '+v.baseline_sites+' places that could reach '+esc(svc)+' lose road access to it"><i style="width:'+pct+'%"></i></div><p class="impact-service-note">can no longer reach any of the '+(n==null?'':n.toLocaleString()+' ')+'mapped '+esc(svc)+' site'+(n===1?'':'s')+' by road</p></div>';}).join(""):'';
  if(serviceRows.length){const same=serviceRows.length>1&&serviceRows.every(([,v])=>v.value===serviceRows[0][1].value);$("#impactServiceSummary").innerHTML+='<p class="impact-section-note">Places are mapped buildings and sites, not people.'+(same?' The same places lose every service here: they are cut off from all the roads that lead to them.':' A place can count under more than one service.')+'</p>';}
  const population=t.residents_in_affected_areas;
  $("#populationContext").innerHTML=population.value===0?'<p class="muted small">No residents counted in affected census areas (whole-area context only).</p>':population.value==null?'<p class="muted small">Population data unavailable.</p>':
    '<strong>'+population.value.toLocaleString()+'</strong><span> residents in affected census areas'+(population.year?' · '+esc(population.year):'')+'</span><p class="muted small">Whole-area population, not people isolated.</p>';
  const rc=$("#routeCard"),details=$("#routeDetails");
  $("#routeDisclosure").hidden=!m.position_set;
  if(!m.position_set){rc.textContent="No position set.";details.replaceChildren();}
  else {
    const min=v=>v==null?"No route":v.toFixed(1)+" min";
    const delta=m.delay_min==null?"—":(m.delay_min>0?"+":"")+m.delay_min.toFixed(1)+" min";
    rc.innerHTML='<div class="mobility-numbers"><div><span>Normal road</span><strong>'+min(m.normal?.minutes)+'</strong></div><div><span>Current road</span><strong>'+min(m.current?.minutes)+'</strong></div><div><span>Change</span><strong class="'+(m.delay_min>0?"delay":"")+'">'+delta+'</strong></div></div>'+
      (m.current?'<p class="route-target">'+esc(m.current.name||"Selected destination")+' · '+m.current.distance_km.toFixed(1)+' km</p>':'<p class="bad">No open road route.</p>')+
      '<p class="muted small">'+esc(m.policy==="same selected destination"?"Same destination · modeled free-flow times":"Model-selected exit in each scenario · modeled free-flow times")+'</p>'+
      (m.explanation?'<p class="route-explanation-short">'+esc(m.explanation)+'</p>':'');
    if(roadOptions.length)rc.innerHTML+='<div class="road-route-options"><b>Road corridors</b>'+roadOptions.map((r,i)=>'<p><strong style="color:'+ROUTE_COLORS['road-'+(i+1)]+'">Road '+(i+1)+'</strong> · '+esc(r.name||"Model exit")+' · '+(r.time/60).toFixed(1)+' min · '+(r.len/1000).toFixed(1)+' km'+(i?' <small> · '+Math.round(r.shared_access_m)+' m common local access</small>':"")+'</p>').join("")+'<p class="muted small">Modeled free-flow times. Distinct physical road segments after up to 150 m of common initial access. Not proof of independent infrastructure; search is not exhaustive.</p></div>';
    const ra0=routeAssessment();
    if(railAlternative)rc.innerHTML+='<div class="rail-route-detail"><b>Theoretical road–rail option</b><p>'+esc(railAlternative.stations.map(s=>s.name).join(' → '))+' · '+(railAlternative.distance_m/1000).toFixed(1)+' km mapped distance</p><p class="muted small">'+(railAlternative.target==="rail_boundary"?"To rail boundary of study area.":railAlternative.target==="destination"?"To selected destination.":"To a road model exit.")+' Service availability unknown.</p>'+(railDependency()?.shares_road_access?'<p class="muted small">Shared road access · '+railDependency().shared_access_m+' m also used by a road corridor. Rail is a continuation, not a separate access corridor.</p>':railDependency()?.shares_road_segments?'<p class="muted small">Shares '+railDependency().shared_road_m+' m of road with a displayed corridor; not independent.</p>':'')+'</div>';
    {const dep=routeDependencyInfo();if(dep&&(roadOptions.length>1||railAlternative)){rc.innerHTML+=sharedDepsHtml(dep);wireSharedDeps();}}
    if(ra0.smoke_exposure)rc.innerHTML+='<p class="muted small">'+esc(routeText(ra0))+'</p>';
    if(ra0.state==="exposed_only")rc.innerHTML+=('<p class="bad">'+esc(routeText(ra0)+' '+exposureText(ra0))+'</p>');
    const streets=route?.reachable?runs(route.ks):[];
    details.innerHTML=streets.length?'<ol>'+streets.map(r=>'<li>'+esc(r.name)+'</li>').join("")+'</ol>':'<p>No current modeled road route.</p>';
    if(railAlternative)details.innerHTML+='<p><b>Road–rail option</b> · '+esc(railAlternative.stations.map(s=>(s.direction==="board"?"Board at ":"Alight at ")+s.name).join(" · "))+'</p><p class="muted small">Rail '+(railAlternative.rail_m/1000).toFixed(1)+' km · road '+(railAlternative.road_m/1000).toFixed(1)+' km · station links '+railAlternative.transfer_m+' m. No service times known.</p>';
  }
  $("#exitContext").textContent=m.position_set?m.reachable_exits+" of "+m.total_exits+" reachable from your position · "+m.normal_reachable_exits+" normally":m.total_exits+" modeled exits · Set a position on Map to compare access";
  $("#exitsSummary").textContent="Model exits";
  $("#exitListToggle").textContent=`All ${m.total_exits} mapped exits`;
  $("#serviceListToggle").textContent=Object.values(info.essential_access).some(v=>v.value>0)?"Service access details · losses found":"Service access details";
  const max=Math.max(1,...m.exits.map(e=>e.minutes??0));
  $("#exits").innerHTML=m.exits.map(e=>'<li class="exit-option'+(e.selected?' selected-exit':'')+'"><div class="exit-row"><span>'+esc(e.name==="Unnamed road"?e.side+" exit":e.name)+' <small>'+esc(e.side??"")+'</small></span><strong class="'+(e.reachable===false?"bad":"")+'">'+(e.minutes==null?(e.reachable===false?"No route":"—"):e.minutes.toFixed(1)+" min")+'</strong></div>'+
    (e.minutes!=null?'<div class="exit-track"><i style="width:'+100*e.minutes/max+'%"></i></div>':'')+
    (e.selected?'<small class="exit-selected-label">Current route</small>':'')+(e.risk_flag?'<small>Modeled risk flag</small>':'')+'</li>').join("");
  $("#serviceAccessStats").innerHTML=Object.entries(info.essential_access).map(([id,v])=>{
    const pct=v.baseline_sites?100*v.retaining_access/v.baseline_sites:0;
    return '<div class="service-metric"><div class="impact-row"><dt>'+esc(id[0].toUpperCase()+id.slice(1))+'</dt><dd>'+(v.value==null?"Unavailable":v.value.toLocaleString()+' lost access')+'</dd></div>'+
      (v.value==null?'':'<div class="service-track"><i style="width:'+pct+'%"></i></div><p class="muted small">'+v.retaining_access.toLocaleString()+' of '+v.baseline_sites.toLocaleString()+' retain access · '+v.mapped_targets+' mapped service sites</p>')+'</div>';
  }).join("");
  renderTransportCard();
  const ra=routeAssessment(),rs=$("#routeStatus");
  const mobility=$("#mobilityFinding"),depBox=$("#impactDependencyFinding");
  const label=!m.position_set?"Set a starting point on Map to compare journeys.":ra.state==="exposed_only"?"No road route avoids the modeled hazards.":m.current?(m.delay_min>0?`Road access remains, but the modeled journey takes ${m.delay_min.toFixed(1)} min longer.`:m.delay_min<0?`A road route remains; modeled travel time is ${Math.abs(m.delay_min).toFixed(1)} min shorter.`:"A modeled road route remains open."):railAlternative?"No open road route; a theoretical road–rail option exists.":"No open modeled road route from your position.";
  mobility.innerHTML='<p class="impact-mobility-lead">'+esc(label)+'</p>';
  if(m.position_set&&m.current&&ra.state!=="exposed_only")mobility.innerHTML+='<div class="impact-trip"><strong>'+m.current.minutes.toFixed(1)+' min</strong><span>Estimated road journey'+(m.delay_min===0?' · unchanged':m.delay_min!=null?' · '+(m.delay_min>0?'+':'')+m.delay_min.toFixed(1)+' min':'')+'</span></div>';
  if(ra.smoke_exposure)mobility.innerHTML+='<p class="impact-secondary">Current route is open but has modeled smoke exposure. Times are free-flow estimates.</p>';
  if(m.position_set&&t.buildings.value>0)mobility.innerHTML+='<p class="impact-section-note">This journey starts at one point. Other buildings may have lost access even if this route remains open.</p>';
  const diagram=$("#routeCard .dependency-finding");depBox.replaceChildren();if(diagram){depBox.append(diagram.cloneNode ? diagram.cloneNode(true) : diagram);}
  else if(railAlternative){const note=document.createElement("p");note.className="impact-secondary";note.textContent="A theoretical road–rail option is mapped. Service availability is unknown.";depBox.append(note);}
  else if(info.transport?.available&&info.transport.items?.some(n=>n.status==="exposed"||n.status==="interrupted")){const note=document.createElement("p");note.className="impact-secondary";note.textContent="Some transport infrastructure is exposed or interrupted.";depBox.append(note);}
  if(rs){
    const count=roadOptions.length,multiple=count>1||count>0&&!!railAlternative;
    const show=multiple||["exposed_only","no_path","rail_alternative"].includes(ra.state);
    rs.hidden=!show;rs.dataset.state=multiple?"multiple":ra.state;
    const sharedRail=multiple&&railAlternative&&railDependency()?.shares_road_segments;
    rs.textContent=!show?"":multiple?(sharedRail?"Road + rail · shared":count+" road"+(count>1?"s":"")+(railAlternative?" + rail":"")):ra.state==="rail_alternative"?"Rail option":ra.state==="exposed_only"?(ra.closed_m>0?"Road blocked":"Road exposed"):"No road path";
    const detail=multiple?count+" modeled road corridor(s)."+(railAlternative?" Theoretical road–rail option; service availability unknown."+(railDependency()?.shares_road_access?" Shares road access with a displayed road route.":railDependency()?.shares_road_segments?" Shares road segments with a displayed road route.":""):"")+" View route details.":show?(ra.origin_in_hazard?"Your position is inside a modeled hazard. ":"")+routeText(ra)+(ra.state==="exposed_only"?" "+exposureText(ra):""):"";
    rs.setAttribute("aria-label",detail+" View impact");rs.setAttribute("title",detail);
    rs.onclick=()=>showView("impact");
    $("#stage").classList.toggle("route-status-active",show);
  }
  $("#openShare").disabled=false;
  resilienceUi?.render();window.__agent?.refreshGuided?.();
}
function renderTransportCard(){
  const body=$("#transportBody");if(!body)return;
  const t=transportInformation();
  if(!t.available){body.innerHTML='<p class="muted small">'+esc(t.summary)+'</p>';return;}
  const rows=MODE_ORDER.map(mode=>{
    const s=t.summary_by_mode[mode],list=t.items.filter(n=>n.mode===mode);
    if(!s.mapped)return '<div class="transport-mode"><h3>'+esc(MODE_LABEL[mode])+'</h3><p class="muted small">None mapped in this territory snapshot.</p></div>';
    const line=s.mapped+" mapped"+(s.inside_hazard?" · "+s.inside_hazard+" inside a modeled hazard":"")+(s.rail_line_cut?" · "+s.rail_line_cut+" on a cut line":"")+(s.with_road_access!=null?" · "+s.with_road_access+" with road access":"");
    // Exposed and interrupted items are always listed; the other items fill up to 5 rows and the rest are one click away (nothing is dropped).
    const affected=list.filter(n=>n.status==="exposed"||n.status==="interrupted"),others=list.filter(n=>!affected.includes(n));
    const row=n=>'<li class="t-'+n.status+'"><span>'+esc(n.name)+'<small>'+esc(n.label+" · "+n.status_text)+'</small></span><strong>'+(n.road_minutes!=null?n.road_minutes.toFixed(1)+" min by road":n.straight_line_m!=null&&n.status!=="exposed"?n.straight_line_m.toLocaleString()+" m straight":"")+'</strong></li>';
    const room=Math.max(0,5-affected.length),hidden=others.slice(room);
    return '<div class="transport-mode"><h3>'+esc(MODE_LABEL[mode])+'</h3><p class="muted small">'+esc(line)+'</p><ul>'+affected.map(row).join("")+others.slice(0,room).map(row).join("")+'</ul>'+
      (hidden.length?'<details class="transport-all"><summary>Show '+hidden.length+' more of '+list.length+' mapped</summary><ul>'+hidden.map(row).join("")+'</ul></details>':"")+'</div>';
  }).join("");
  let lead="";
  const alt=t.alternatives_to_road;
  if(alt?.applies&&(alt.with_road_access.length||alt.unaffected_without_modeled_road_access.length))
    lead='<p class="transport-note"><b>Road access is reduced.</b> Mapped infrastructure outside the modeled hazards: '+esc([...alt.with_road_access,...alt.unaffected_without_modeled_road_access].slice(0,4).map(n=>n.name+" ("+n.kind.toLowerCase()+")").join("; "))+'. Whether any service runs is unknown.</p>';
  if(t.rail.edges_cut_by_modeled_hazards)lead+='<p class="transport-note">'+t.rail.edges_cut_by_modeled_hazards+' rail segments intersect a modeled hazard.</p>';
  const modes=MODE_ORDER.filter(mode=>t.summary_by_mode[mode]?.mapped>0);
  const summary=modes.map(mode=>{const s=t.summary_by_mode[mode];return `<div class="transport-overview-row"><span>${esc(MODE_LABEL[mode])}</span><strong>${s.mapped} mapped${s.inside_hazard?` · ${s.inside_hazard} exposed`:""}${s.rail_line_cut?` · ${s.rail_line_cut} on interrupted lines`:""}</strong></div>`;}).join("");
  const affected=t.items.filter(n=>n.status==="exposed"||n.status==="interrupted");
  const affectedLead=affected.length?`<p class="transport-note" id="affectedTransport"><strong>Modeled disruption:</strong> ${affected.slice(0,3).map(n=>esc(n.name+" ("+n.status_text+")")).join("; ")}${affected.length>3?` · ${affected.length-3} more in the inventory`:""}.</p>`:"";
  body.innerHTML=affectedLead+lead+summary+`<details class="impact-details" id="transportInventory"><summary>Mapped transport sites</summary>${rows}</details>`;
}

/* ---------- canvas ---------- */
const cv = $("#map"), ctx = cv.getContext("2d");
let W = 0, H = 0, dpr = 1;
const savedLayers=["showBuildings","showServices","showCensus","showTransport"];
let pendingMapSession=null;
function snapshotMapSession(){
  const v=restorationPreview?.mapView??view;
  const camera=pendingMapSession??(W>0&&H>0&&Number.isFinite(v.s)&&v.s>0?{x:(W/2-v.ox)/v.s,y:(H/2-v.oy)/v.s,s:v.s}:null);
  return {camera,layers:Object.fromEntries(savedLayers.map(id=>[id,$("#"+id).checked===true]))};
}
function applyPendingMapSession(){
  if(!pendingMapSession||!W||!H||!studyBounds)return;
  const c=pendingMapSession;pendingMapSession=null;
  const s=zoomScale(c.s);view={s,ox:W/2-c.x*s,oy:H/2-c.y*s};keepStudyInView();
}
function restoreMapSession(saved){
  if(!saved||typeof saved!=="object")return;
  for(const id of savedLayers)if(typeof saved.layers?.[id]==="boolean")$("#"+id).checked=saved.layers[id];
  const c=saved.camera;
  if(c&&[c.x,c.y,c.s].every(Number.isFinite)&&c.s>0&&c.s<=8){pendingMapSession={x:c.x,y:c.y,s:c.s};applyPendingMapSession();}
  if(X&&W&&H)draw();
}
function resize() {
  const width = cv.clientWidth, height = cv.clientHeight;
  if (!width || !height) return;
  if (W && H) {
    view.ox += (width - W) / 2;
    view.oy += (height - H) / 2;
  }
  dpr = devicePixelRatio || 1;
  W = width;
  H = height;
  cv.width = W * dpr;
  cv.height = H * dpr;
  applyPendingMapSession();
  if (X) draw();
}
function fit() {
  if (!studyBounds) {
    studyBounds = {
      left: Math.min(...X), right: Math.max(...X),
      top: Math.min(...Y), bottom: Math.max(...Y),
    };
  }
  const { left, right, top, bottom } = studyBounds;
  W = cv.clientWidth;
  H = cv.clientHeight;
  const s = Math.min(W / (right - left), H / (bottom - top)) * 0.94;
  view = { s, ox: W / 2 - (left + right) / 2 * s, oy: H / 2 - (top + bottom) / 2 * s };
}

function zoomScale(scale) {
  const minimum = Math.max(0.0025, Math.min(
    W / (studyBounds.right - studyBounds.left), H / (studyBounds.bottom - studyBounds.top),
  ) * 0.86);
  return Math.max(minimum, Math.min(8, scale));
}

function keepStudyInView() {
  if (!studyBounds) return;
  const { left, right, top, bottom } = studyBounds;
  const [x, y] = toWorld(W / 2, H / 2);
  view.ox = W / 2 - Math.max(left, Math.min(right, x)) * view.s;
  view.oy = H / 2 - Math.max(top, Math.min(bottom, y)) * view.s;
}

let hintTimeout;
function setMapHint(message) {
  const hint = $("#hint");
  if (hint.textContent === message) return;
  clearTimeout(hintTimeout);
  hint.textContent = message;
  hint.hidden = false;
}

function hideHintAfterInteraction() {
  const hint = $("#hint");
  clearTimeout(hintTimeout);
  if (!hint.hidden) hintTimeout = setTimeout(() => { hint.hidden = true; }, 4000);
}

const mapMenuSelectors = ["#mapLegend"];
function closeMapMenus(except) {
  for (const selector of mapMenuSelectors) {
    if (selector !== except) $(selector).open = false;
  }
}

function returnToStudy() {
  fit();
  closeMapMenus();
  setMapHint("Tap the map to set your position.");
  draw();
}
const px = (i) => X[i] * view.s + view.ox, py = (i) => Y[i] * view.s + view.oy;
const toWorld = (sx, sy) => [(sx - view.ox) / view.s, (sy - view.oy) / view.s];
const metersPerPx = () => 1 / view.s;

function lines(segs, style, w, dash) {
  ctx.beginPath();
  for (const s of segs) { ctx.moveTo(px(segU[s]), py(segU[s])); ctx.lineTo(px(segV[s]), py(segV[s])); }
  ctx.strokeStyle = style; ctx.lineWidth = w; ctx.setLineDash(dash || []); ctx.stroke(); ctx.setLineDash([]);
}
const hazardMarkers = {
  smoke: {icon:"≈",color:"#c1c8cc"},
  fire: { icon: "🔥", color: "#ffbe68" },
  flood: { icon: "🌊", color: "#78d6f5" },
  zone: { icon: "⛔", color: "#ff9ba6" },
  road: { icon: "🚧", color: "#ffda73" },
  junction: { icon: "×", color: "#efa9ff" },
};

let selectedHazardId = null, previewRadius = null, pendingPlacement=null,secondaryPanelOpen=false;
function hazardMarkerPoint(hazard) {
  const [wx, wy] = toXY(...(hazard.kind==="smoke"&&hazard.curve?curveCentre(hazard.curve):[hazard.lat,hazard.lon]));
  return [wx * view.s + view.ox, wy * view.s + view.oy];
}

function selectHazard(hazard) {
  selectedHazardId = hazard?.id ?? null;
  previewRadius = null;
  const adjustable = isAreaHazard(hazard?.kind) && !hazard.curve;
  $("#selectedRadiusControl").hidden = !adjustable;
  $("#radiusControl").hidden = !!hazard || !isAreaHazard(tool);
  if (adjustable) {
    $("#selectedRadius").value = hazard.r;
    $("#selectedRadiusValue").textContent = hazard.r + " m";
  }
  if (hazard?.curve&&hazard.kind!=="smoke") setMapHint(hazard.secondary?"Drag points to adjust the damage area.":"Drag points or handles. Tap the outline to add a point, tap a point to switch smooth or corner, Shift+tap deletes it.");
  $("#selectedHazard").hidden = !hazard;
  $("#selectedHazardName").textContent = hazard?.label ?? "";
  $("#secondaryEffects").hidden=!hazard||!!hazard.secondary||!["fire","flood"].includes(hazard.kind);
  syncHazardEditor();
}

let pendingSecondaryDamage=null,secondaryDialogParent=null;
function cancelSecondaryPlacement(){pendingSecondaryDamage=null;pendingPlacement=null;$("#secondaryPlacement").hidden=true;}
function editorState(){return secondaryPanelOpen?"secondary":pendingSecondaryDamage?"damage":selectedHazardId?"selected":tool?"place":"choose";}
function secondaryChildren(parent){
  return parent?.eventKey?hazards.filter(h=>h.secondary?.parent===parent.eventKey):[];
}
const damageNames={bridge_damage:"Road / bridge",landslide:"Landslide",debris:"Debris"};
function secondaryParentOf(h){return h?.secondary?hazards.find(p=>p.eventKey===h.secondary.parent&&!p.secondary):null;}
function hideEditorMapHint(){clearTimeout(hintTimeout);const hint=$("#hint");hint.hidden=true;hint.textContent="";}
function syncHazardEditor(){
  const editor=$("#mapEditor");
  if(editor.hidden)return;
  if(selectedHazardId&&!hazards.some(h=>h.id===selectedHazardId)){selectedHazardId=null;secondaryPanelOpen=false;}
  if(pendingSecondaryDamage&&!hazards.some(h=>h.id===pendingSecondaryDamage.parent))cancelSecondaryPlacement();
  const mode=editorState(),choosing=mode==="choose",placing=mode==="place",selected=mode==="selected",damage=mode==="damage",secondary=mode==="secondary";
  const current=hazards.find(h=>h.id===selectedHazardId),parent=secondaryParentOf(current),dialogParent=hazards.find(h=>h.id===secondaryDialogParent);
  const smoke=secondary&&dialogParent?.kind==="fire",areaDamage=damage&&pendingSecondaryDamage.type!=="bridge_damage",drawingDamage=areaDamage&&pendingSecondaryDamage.shape!=="circle";
  editor.dataset.mode=mode;
  editor.dataset.effect=smoke?"smoke":secondary?"flood":damage?"damage":selected&&(current?.secondary||["fire","flood"].includes(current?.kind))?"related":"";
  $("#hazardChooser").hidden=!choosing;
  $("#hazardBack").hidden=choosing||smoke;
  $("#hazardBack").setAttribute("aria-label",secondary||damage?"Back to source obstacle":"Back to obstacles");
  $("#clearEditorHazards").hidden=!choosing;
  $("#finishEdit").hidden=secondary||damage;
  $("#secondaryCancel").hidden=!smoke;$("#secondarySave").hidden=!smoke;
  $("#damageApply").hidden=!damage;
  $("#damageApply").disabled=!damage||!(drawingDamage?(penDraft?.pts.length??0)>=3:pendingPlacement);
  $("#damageApply").textContent=drawingDamage?"Apply area":"Apply damage";
  $("#selectedHazard").hidden=!selected;
  $("#selectedRadiusControl").hidden=!selected||!current||!isAreaHazard(current.kind)||!!current.curve;
  const canEditSmoke=current?.kind==="smoke"&&parent?.kind==="fire",children=secondaryChildren(current);
  $("#secondaryEffects").hidden=!selected||!current||!(canEditSmoke||!current.secondary&&["fire","flood"].includes(current.kind));
  $("#secondaryEffects").textContent=canEditSmoke?"≈ Edit smoke":current?.kind==="fire"?(children.some(h=>h.kind==="smoke")?"≈ Edit smoke":"≈ Add smoke"):children.length?"＋ Flood damage · "+children.length+" linked":"＋ Add flood damage";
  $("#secondarySource").hidden=!selected||!current?.secondary;
  $("#secondarySourceLabel").textContent=current?.secondary?(parent?"Linked to: "+parent.label:"Source removed: "+current.secondary.parentLabel+" · damage remains"):"";
  $("#secondaryParent").hidden=!parent;
  const shape=damage?pendingSecondaryDamage.shape:areaShape;
  $("#shapeControl").hidden=!(placing&&isAreaHazard(tool)||areaDamage)||!!penDraft;
  for(const b of document.querySelectorAll("[data-shape]")){const active=b.dataset.shape===shape;b.classList.toggle("active",active);b.setAttribute("aria-pressed",String(active));}
  $("#radiusControl").hidden=!placing||!isAreaHazard(tool)||areaShape!=="circle";
  $("#secondaryDamageRadiusLabel").hidden=!areaDamage||shape!=="circle";
  $("#shapeDraftControls").hidden=!(placing||drawingDamage)||!penDraft;
  $("#closeShape").hidden=damage;
  $("#secondaryDialog").hidden=!secondary;
  $("#placementConfirm").hidden=!placing||!pendingPlacement;
  $("#secondaryPlacement").hidden=true;
  $("#hazardEditorTitle").textContent=secondary?(smoke?"Smoke":"Flood damage"):damage?"Add "+(damageNames[pendingSecondaryDamage.type]??"damage"):selected?"Edit obstacle":placing?({fire:"Add fire",flood:"Add flood",zone:"Add closed area",road:"Add roadblock"}[tool]??"Add obstacle"):"Obstacles";
  $("#hazardEditorHint").textContent=choosing?(hazards.length?"Tap an obstacle on the map to edit it.":"Choose a type to add an obstacle."):secondary?"":selected?(current?.secondary?"Adjust or remove this effect.":"Adjust or remove the selected obstacle."):pendingPlacement?"Tap to reposition, or apply.":penDraft?`${penDraft.pts.length} points · ${penDraft.pts.length<3?"Add at least 3 points":"Apply area to finish"}`:damage?(pendingSecondaryDamage.type==="bridge_damage"?"Tap a road segment.":drawingDamage?"Tap to outline the damage.":"Tap a road node to place damage."):placing&&isAreaHazard(tool)&&areaShape!=="circle"?"Tap the map to draw the outline.":placing?"Tap the map to preview the location.":"";
  $("#hazardEditorHint").hidden=secondary;
  $("#applyPlacement").textContent="Apply obstacle";
}
function readSmokeDraft(){return SH.validateSmoke({direction:Number($("#secondaryDirection").value),distance:Number($("#secondaryDistance").value),width:Number($("#secondaryWidth").value),intensity:Number($("#secondaryIntensity").value)});}
function syncSecondaryInputs(){
  for(const id of ["secondaryDistance","secondaryWidth","secondaryDamageRadius"])$("#"+id+"Value").textContent=Number($("#"+id).value).toLocaleString("en-US")+" m";
  const d=Number($("#secondaryDirection").value),compass=["N","NE","E","SE","S","SW","W","NW"];
  $("#secondaryDirectionValue").textContent=compass[Math.round(d/45)%8]+" · "+d+"°";
  $("#smokeArrow").style.transform="rotate("+d+"deg)";
  for(const button of document.querySelectorAll("[data-smoke-intensity]")){const active=button.dataset.smokeIntensity===$("#secondaryIntensity").value;button.setAttribute("aria-pressed",String(active));button.classList.toggle("active",active);}
  if(pendingSecondaryDamage)pendingSecondaryDamage.radius=Number($("#secondaryDamageRadius").value);
  redraw();
}
function closeSecondaryPanel(){secondaryPanelOpen=false;hideEditorMapHint();syncHazardEditor();redraw();}
function showPlacement(i,ks=null){pendingPlacement={i,ks};if(pendingSecondaryDamage)hideEditorMapHint();syncHazardEditor();draw();}
function returnToDamageSource(){
  const parent=hazards.find(h=>h.id===pendingSecondaryDamage?.parent);
  selectTool(null);
  if(parent){selectHazard(hazards.find(h=>h.id===parent.id));hideEditorMapHint();openSecondaryDialog();}
}
function applyPlacement(){
  if(!pendingPlacement)return;
  const {i,ks}=pendingPlacement,draft=pendingSecondaryDamage,kind=tool;pendingPlacement=null;
  try{
    const id=draft?addFloodDamage(draft.parent,draft.type,{i,ks:ks??undefined,radius:draft.radius}):(()=>{markCustomScenario();return addHazard(kind,i,kind==="road"?0:Number($("#radius").value),ks??undefined);})();
    pendingSecondaryDamage=null;tool=null;selectHazard(hazards.find(h=>h.id===id));draw();
  }catch(e){if(draft)pendingSecondaryDamage=draft;syncHazardEditor();setMapHint(String(e?.message??"Unable to apply obstacle"));draw();}
}
$("#hazardBack").onclick=()=>{if(secondaryPanelOpen)closeSecondaryPanel();else if(pendingSecondaryDamage)returnToDamageSource();else selectTool(null);};
$("#cancelPlacement").onclick=()=>{pendingPlacement=null;syncHazardEditor();draw();};
$("#applyPlacement").onclick=applyPlacement;
$("#damageApply").onclick=()=>{if(penDraft)finishPen();else applyPlacement();};
for(const id of ["secondaryDistance","secondaryWidth","secondaryDamageRadius"])$("#"+id).oninput=syncSecondaryInputs;
for(const b of document.querySelectorAll("[data-smoke-intensity]"))b.onclick=()=>{$("#secondaryIntensity").value=b.dataset.smokeIntensity;syncSecondaryInputs();};
function rotateSmoke(delta){$("#secondaryDirection").value=String((Number($("#secondaryDirection").value)+delta+360)%360);syncSecondaryInputs();}
$("#smokeTurnLeft").onclick=()=>rotateSmoke(-45);
$("#smokeTurnRight").onclick=()=>rotateSmoke(45);
function smokeCentre(parent){return toXY(...(parent.curve?curveCentre(parent.curve):[parent.lat,parent.lon]));}
function aimSmoke(sx,sy){
  const parent=hazards.find(h=>h.id===secondaryDialogParent&&h.kind==="fire");
  if(!parent)return;
  const [x,y]=smokeCentre(parent),[wx,wy]=toWorld(sx,sy),dx=wx-x,dy=wy-y,d=Math.hypot(dx,dy);
  if(d<1)return;
  $("#secondaryDirection").value=String((Math.round(Math.atan2(dx,-dy)*180/Math.PI)+360)%360);
  $("#secondaryDistance").value=String(Math.max(200,Math.min(5000,Math.round(d/100)*100)));
  syncSecondaryInputs();
}
function revealSecondarySource(parent){
  // Pan only when the source would be under the sheet or off screen. Do not zoom.
  const [x,y]=parent.kind==="fire"?toScreen(smokeCentre(parent)):hazardMarkerPoint(parent);
  const map=cv.getBoundingClientRect(),sheet=$("#mapEditor").getBoundingClientRect(),visible=Math.min(H,sheet.top-map.top);
  if(x<34||x>W-50||y<30||y>visible-24){view.ox+=W*.47-x;view.oy+=Math.max(45,visible*.48)-y;keepStudyInView();redraw();}
}
function renderFloodDamage(parent){
  const list=$("#secondaryDamageList");list.replaceChildren();
  const children=secondaryChildren(parent).filter(h=>h.secondary.type!=="smoke");
  if(children.length){const heading=document.createElement("p");heading.className="secondary-list-label";heading.textContent="Existing damage · "+children.length;list.append(heading);}
  for(const child of children){
    const row=document.createElement("div");row.className="secondary-damage-row";
    const edit=document.createElement("button");edit.type="button";edit.className="ghost damage-edit";edit.textContent=child.label;edit.setAttribute("aria-label","Inspect "+child.label);
    edit.onclick=()=>{closeSecondaryPanel();selectHazard(hazards.find(h=>h.id===child.id));revealSecondarySource(child);draw();};
    const remove=document.createElement("button");remove.type="button";remove.className="ghost damage-remove";remove.textContent="Remove";remove.setAttribute("aria-label","Remove "+child.label);
    remove.onclick=()=>{removeHazard(child.id);renderFloodDamage(hazards.find(h=>h.id===parent.id));};
    row.append(edit,remove);list.append(row);
  }
  list.hidden=!children.length;
}
function openSecondaryDialog(){
  const selected=hazards.find(h=>h.id===selectedHazardId);
  const parent=selected?.kind==="smoke"?secondaryParentOf(selected):selected&&!selected.secondary&&["fire","flood"].includes(selected.kind)?selected:null;
  if(!parent)return;
  selectHazard(parent);secondaryDialogParent=parent.id;cancelSecondaryPlacement();
  const fire=parent.kind==="fire",smoke=secondaryChildren(parent).find(h=>h.secondary.type==="smoke");
  secondaryPanelOpen=true;hideEditorMapHint();
  $("#secondaryDialogContext").textContent="Linked to · "+parent.label;$("#secondaryDialogContext").hidden=false;
  $("#secondarySmokePanel").hidden=!fire;$("#secondaryFloodPanel").hidden=fire;
  $("#secondaryError").textContent="";$("#secondaryError").hidden=true;
  $("#secondarySave").textContent="Apply";
  $("#secondaryRemoveSmoke").hidden=!smoke;
  if(fire){
    const p=smoke?.secondary.params??{direction:45,distance:2000,width:800,intensity:.5};
    $("#secondaryDirection").value=String(p.direction);$("#secondaryDistance").value=String(p.distance);
    $("#secondaryWidth").value=String(p.width);$("#secondaryIntensity").value=String(p.intensity);
  }else renderFloodDamage(parent);
  syncHazardEditor();syncSecondaryInputs();revealSecondarySource(parent);
}
function startFloodDamage(type){
  const parent=hazards.find(h=>h.id===secondaryDialogParent&&h.kind==="flood");
  if(!parent||!Object.hasOwn(damageNames,type))return;
  closeSecondaryPanel();selectTool(null);
  $("#secondaryDamageRadius").value="450";
  pendingSecondaryDamage={parent:parent.id,type,radius:450,shape:"circle"};
  hideEditorMapHint();syncHazardEditor();syncSecondaryInputs();
}
function saveSecondaryDialog(){
  const parent=hazards.find(h=>h.id===secondaryDialogParent&&h.kind==="fire");if(!parent)return;
  try{
    setSmoke(parent.id,readSmokeDraft());
    closeSecondaryPanel();selectHazard(hazards.find(h=>h.id===parent.id));hideEditorMapHint();draw();
  }catch(e){$("#secondaryError").textContent=String(e?.message??"Unable to apply smoke");$("#secondaryError").hidden=false;}
}
function placeSecondaryDamage(sx,sy){
  const draft=pendingSecondaryDamage;if(!draft)return;
  if(view.s<.002){setMapHint("Zoom in before placing damage.");return;}
  const road=draft.type==="bridge_damage",segment=road?nearSegment(sx,sy,18):-1;
  const i=road?(segment<0?-1:segU[segment]):nearJunction(sx,sy,40);
  if(i<0){setMapHint("Tap closer to a mapped road.");return;}
  showPlacement(i,road?segEdges[segment]:null);
}
$("#secondaryEffects").onclick=openSecondaryDialog;
$("#secondarySave").onclick=saveSecondaryDialog;
$("#secondaryCancel").onclick=closeSecondaryPanel;
for(const b of document.querySelectorAll("[data-damage-type]"))b.onclick=()=>startFloodDamage(b.dataset.damageType);
$("#secondaryParent").onclick=()=>{const parent=secondaryParentOf(hazards.find(h=>h.id===selectedHazardId));if(parent){selectHazard(parent);hideEditorMapHint();revealSecondarySource(parent);draw();}};
$("#secondaryRemoveSmoke").onclick=()=>{setSmoke(secondaryDialogParent,null);closeSecondaryPanel();selectHazard(hazards.find(h=>h.id===secondaryDialogParent));hideEditorMapHint();draw();};
$("#secondaryCancelPlacement").onclick=returnToDamageSource;
function drawSecondaryLinks(){
  if($("#mapEditor").hidden)return;
  const selected=hazards.find(h=>h.id===selectedHazardId),parent=secondaryParentOf(selected)??(selected?.eventKey?selected:hazards.find(h=>h.id===pendingSecondaryDamage?.parent));
  if(!parent)return;
  const children=secondaryChildren(parent);
  if(!children.length)return;
  ctx.save();ctx.strokeStyle="#cfaa78";ctx.lineWidth=1.5;ctx.setLineDash([5,4]);ctx.globalAlpha=.85;
  const a=hazardMarkerPoint(parent);
  for(const child of children){if(secondaryPanelOpen&&parent.kind==="fire")continue;const b=hazardMarkerPoint(child);ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b);ctx.stroke();}
  ctx.restore();
}
function drawHazardMarkers() {
  drawSecondaryLinks();
  ctx.save();
  ctx.font = "700 17px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const hazard of hazards) {
    if(secondaryPanelOpen&&hazard.kind==="smoke"&&hazard.secondary?.parent===hazards.find(p=>p.id===secondaryDialogParent)?.eventKey)continue;
    const marker = hazard.secondary&&hazard.kind!=="smoke"?{icon:hazard.secondary.type==="bridge_damage"?"×":"!",color:"#cfaa78"}:hazardMarkers[hazard.kind];
    if (!marker) continue;
    const [x, y] = hazardMarkerPoint(hazard);
    if (x < -15 || y < -15 || x > W + 15 || y > H + 15) continue;
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.fillStyle = marker.color;
    ctx.fill();
    ctx.strokeStyle = "#161d26";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#161d26";
    ctx.fillText(marker.icon, x, y);
    if (hazard.id === selectedHazardId) {
      ctx.beginPath();
      ctx.arc(x, y, 17, 0, Math.PI * 2);
      ctx.strokeStyle = "#fff";
      ctx.stroke();
    }
  }
  ctx.restore();
}

// One collision space for all map text. Route labels take precedence over context labels.
let mapLabelRects=[],mapContextLabels=[];
const labelIntersects=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y;
function reserveMapPoint(x,y,r){mapLabelRects.push({x:x-r,y:y-r,w:2*r,h:2*r});}
function drawContextLabels(){
  ctx.save();ctx.textAlign="left";ctx.textBaseline="middle";
  for(const item of mapContextLabels.sort((a,b)=>b.priority-a.priority)){
    const {x,y,text,priority}=item;ctx.font=priority>=3?"bold 12px sans-serif":"11px sans-serif";
    const w=Math.min(ctx.measureText(text).width+12,Math.min(W-16,180)),h=20;
    if(w<20)continue;
    const boxes=[{x:x+11,y:y-h/2,w,h},{x:x-w-11,y:y-h/2,w,h},{x:x-w/2,y:y-32,w,h},{x:x-w/2,y:y+12,w,h}];
    const r=boxes.find(b=>b.x>=5&&b.x+b.w<=W-5&&b.y>=60&&b.y+b.h<=H-74&&!mapLabelRects.some(p=>labelIntersects(b,p)));
    if(!r)continue;mapLabelRects.push(r);ctx.beginPath();ctx.roundRect(r.x,r.y,r.w,r.h,4);ctx.fillStyle="#101820e8";ctx.fill();ctx.fillStyle=priority>=3?"#e9fff2":"#d1dce5";ctx.fillText(text,r.x+6,r.y+h/2,r.w-12);
  }ctx.restore();
}
function drawTransport() {
  if (!transportEval || !$("#showTransport")?.checked || view.s < .002) return;
  const ev = transportEval, hit = ev.blockedEdges;
  // rail lines: thin light track; segments cut by a modeled hazard in hot pink
  const rail = transport.rail, pts = railModel.xy;
  ctx.lineCap = "butt"; ctx.lineJoin = "round";
  const stroke = (pick, color, w, dash) => {
    ctx.beginPath();
    rail.edges.forEach((e, k) => { if (!pick(e, k)) return; const a = pts[e[0]], b = pts[e[1]]; ctx.moveTo(a[0] * view.s + view.ox, a[1] * view.s + view.oy); ctx.lineTo(b[0] * view.s + view.ox, b[1] * view.s + view.oy); });
    ctx.strokeStyle = color; ctx.lineWidth = w; ctx.setLineDash(dash); ctx.stroke(); ctx.setLineDash([]);
  };
  if (rail.edges.length) {
    stroke((e, k) => !(e[3] & 4) && !(hit && hit[k]), "#55736f", 1.25, []);
    stroke((e, k) => !(e[3] & 4) && !(hit && hit[k]), "#111820", .6, [6, 6]);
    stroke((e, k) => (e[3] & 4) && !(hit && hit[k]), "#5f7f7a", 1.2, []);
    stroke((e, k) => hit && hit[k], "#ff3fa4", 3.2, []);
  }
  ctx.lineCap = "round";
  for (const l of transport.lines) {
    ctx.beginPath(); l.xy.forEach(([x, y], i) => (i ? ctx.lineTo(x * view.s + view.ox, y * view.s + view.oy) : ctx.moveTo(x * view.s + view.ox, y * view.s + view.oy)));
    ctx.strokeStyle = l.kind === "ferry_route" ? "#426b84" : "#58697b"; ctx.lineWidth = l.kind === "ferry_route" ? 1.4 : 1.6; ctx.setLineDash(l.kind === "ferry_route" ? [2, 5] : []); ctx.stroke(); ctx.setLineDash([]);
  }
  const color = { rail: "#5fd0c0", water: "#6fb8e8", air: "#e8c26f", bus: "#c8a2ff" };
  transport.nodes.forEach((n, idx) => {
    const x = n.x * view.s + view.ox, y = n.y * view.s + view.oy;
    if (x < -10 || y < -10 || x > W + 10 || y > H + 10) return;
    const st = ev.nodes[idx], bad = st.status === "exposed" || st.status === "interrupted";
    ctx.beginPath();
    if (n.mode === "rail") ctx.rect(x - 6, y - 6, 12, 12);
    else if (n.mode === "water") { ctx.moveTo(x, y - 8); ctx.lineTo(x + 7, y); ctx.lineTo(x, y + 8); ctx.lineTo(x - 7, y); ctx.closePath(); }
    else if (n.mode === "air") { ctx.moveTo(x, y - 8); ctx.lineTo(x + 8, y + 6); ctx.lineTo(x - 8, y + 6); ctx.closePath(); }
    else ctx.roundRect(x - 6, y - 6, 12, 12, 4);
    ctx.fillStyle = bad ? "#ff3fa4" : color[n.mode]; ctx.fill();
    ctx.strokeStyle = "#05070a"; ctx.lineWidth = 2; ctx.stroke();
    const used=railAlternative?.stations?.some(s=>s.id===n.id||s.name===n.name);
    const focused=mapFocus?.kind==="transport"&&mapFocus.id===n.id;
    if(n.name&&(focused||bad||used||view.s>=(W<600?.14:.07))&&(n.kind!=="marina"||focused||bad||view.s>=.18))mapContextLabels.push({x,y,text:n.name,priority:focused?5:bad||used?3:1});
  });
}

// Assemble screen-space route runs, including the road legs of the rail option.
// Visual identity is the unordered original junction pair, not route ID or zoom-dependent pixels.
const roadGeometryKey=k=>`${Math.min(eu[k],ev[k])}:${Math.max(eu[k],ev[k])}`;
function routeDisplayGeometry(){
  const roadSegment=k=>({key:roadGeometryKey(k),a:[px(eu[k]),py(eu[k])],b:[px(ev[k]),py(ev[k])],reverse:eu[k]>ev[k]});
  const options=roadOptions.map((r,i)=>({id:"road-"+(i+1),runs:[{mode:"road",segments:r.ks.map(roadSegment)}]}));
  if(railAlternative){
    const runs=[];
    for(const s of railAlternative.steps){
      let run=runs.at(-1);
      if(!run||run.mode!==s.mode||s.mode==="transfer"){run={mode:s.mode,segments:[],points:[]};runs.push(run);}
      if(s.mode==="road")run.segments.push(roadSegment(s.k));
      else {const pts=s.points.map(toScreen);run.points.push(...(run.points.length?pts.slice(1):pts));}
    }
    options.push({id:"rail",runs});
  }
  if(!route?.reachable&&!railAlternative&&exposureRoute)options.push({id:"blocked",runs:[{mode:"blocked",points:exposureRoute.nodes.map(i=>[px(i),py(i)])}]});
  const roadRuns=options.flatMap(o=>o.runs.filter(r=>r.mode==="road").map(r=>({...r,id:o.id,original:r})));
  const roadDisplay=buildRoadDisplay(roadRuns);
  for(const r of roadDisplay.runs){r.original.points=r.points;r.original.pieces=r.pieces;}
  // Keep the station transfer attached to the original centered road endpoint.
  for(const o of options)for(let i=0;i<o.runs.length;i++){
    const r=o.runs[i];if(r.mode!=="transfer"||!r.points.length)continue;
    const prev=o.runs[i-1],next=o.runs[i+1];
    if(prev?.mode==="road"&&prev.points?.length)r.points[0]=prev.points.at(-1);
    if(next?.mode==="road"&&next.points?.length)r.points[r.points.length-1]=next.points[0];
  }
  return {options,roadStrokes:roadDisplay.strokes};
}
function drawRouteOptions({options,roadStrokes}){
  const trace=points=>{ctx.beginPath();points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));};
  const paint=(o,outline)=>{
    const active=selectedRouteOption===o.id;
    ctx.save();ctx.globalAlpha=selectedRouteOption&&!active?0.22:1;
    ctx.lineJoin="round";ctx.lineCap="round";
    for(const r of o.runs){
      if(r.mode==="road"||!r.points||r.points.length<2)continue;
      const w=r.mode==="transfer"?2:r.mode==="blocked"?3.6:active?4:3.2;
      ctx.setLineDash(r.mode==="blocked"?[7,5]:r.mode==="transfer"?[1,4]:[]);
      trace(r.points);ctx.strokeStyle=outline?"#10161e":ROUTE_COLORS[o.id];ctx.lineWidth=outline?w+1.6:w;ctx.stroke();
    }
    ctx.restore();
  };
  const ordered=[...options].sort((a,b)=>Number(a.id===selectedRouteOption)-Number(b.id===selectedRouteOption));
  const roadPaint=(outline)=>{for(const r of roadStrokes){const style=roadStrokeStyle(r.ids,selectedRouteOption);ctx.save();ctx.globalAlpha=style.alpha;ctx.lineJoin="round";ctx.lineCap="round";ctx.setLineDash(style.dash);trace(r.points);ctx.strokeStyle=outline?"#10161e":style.color;ctx.lineWidth=style.width+(outline?1.6:0);ctx.stroke();ctx.restore();}};
  // Each displayed road edge has exactly one owner in the paint plan, even when multiple options use it.
  roadPaint(true);for(const o of ordered)paint(o,true);
  roadPaint(false);for(const o of ordered)paint(o,false);
}
function drawHazardDraft(){
  if($("#mapEditor").hidden)return;
  ctx.save();ctx.setLineDash([6,4]);ctx.lineWidth=2;ctx.strokeStyle="#b9ddf9";ctx.fillStyle="rgba(125,194,249,.18)";
  if(secondaryPanelOpen){const parent=hazards.find(h=>h.id===secondaryDialogParent&&h.kind==="fire");if(parent)try{const p=readSmokeDraft(),curve=sourceSmokeCurve(parent,p);ctx.beginPath();curveXY(curve).P.forEach(([x,y],i)=>{const [sx,sy]=toScreen([x,y]);i?ctx.lineTo(sx,sy):ctx.moveTo(sx,sy);});ctx.closePath();ctx.fillStyle=`rgba(185,196,205,${.16+p.intensity*.25})`;ctx.strokeStyle="#d6e0e8";ctx.fill();ctx.stroke();const [x,y]=smokeCentre(parent),a=p.direction*Math.PI/180,tip=toScreen([x+Math.sin(a)*p.distance,y-Math.cos(a)*p.distance]),start=toScreen([x,y]);ctx.setLineDash([4,4]);ctx.beginPath();ctx.moveTo(...start);ctx.lineTo(...tip);ctx.stroke();ctx.setLineDash([]);ctx.beginPath();ctx.arc(tip[0],tip[1],6,0,Math.PI*2);ctx.fillStyle="#d6e0e8";ctx.fill();ctx.strokeStyle="#17232c";ctx.stroke();}catch{} }
  else if(pendingPlacement){const {i,ks}=pendingPlacement;ctx.beginPath();if(ks?.length){for(const k of ks){const [x,y]=toScreen([X[eu[k]],Y[eu[k]]]),[xx,yy]=toScreen([X[ev[k]],Y[ev[k]]]);ctx.moveTo(x,y);ctx.lineTo(xx,yy);}ctx.lineWidth=5;ctx.stroke();}else{const [x,y]=toScreen([X[i],Y[i]]);ctx.arc(x,y,(pendingSecondaryDamage?.radius??Number($("#radius").value))*view.s,0,Math.PI*2);ctx.fill();ctx.stroke();}}
  ctx.restore();
}
function draw() {
  if (!X || !W) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  mapLabelRects=[];mapContextLabels=[];
  if(origin>=0)reserveMapPoint(px(origin),py(origin),23);
  if(dest>=0)reserveMapPoint(px(dest),py(dest),23);
  for(const h of hazards){const [x,y]=hazardMarkerPoint(h);reserveMapPoint(x,y,19);}
  // Reserve actual map chrome; context and route labels never cover these hit targets.
  mapLabelRects.push({x:W-61,y:0,w:61,h:60},{x:W-61,y:H-172,w:61,h:172},{x:0,y:H-78,w:Math.min(W,170),h:78});
  syncBasemap(W, H, view);
  if (view.s >= .002 && $("#showCensus").checked) {
    ctx.fillStyle = "#b890ff24";
    ctx.strokeStyle = "#b890ff80";
    ctx.lineWidth = 1;
    for (const block of census) {
      if (!block.junctions.some((i) => isolated[i])) continue;
      ctx.beginPath();
      for (const polygon of block.paths) {
        for (const ring of polygon) {
          ring.forEach(([x, y], i) => {
            const sx = x * view.s + view.ox, sy = y * view.s + view.oy;
            if (i === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          });
          ctx.closePath();
        }
      }
      ctx.fill("evenodd");
      ctx.stroke();
    }
  }
  ctx.lineCap = "round";
  const zoom = Math.max(1, view.s * 6);
  const groups = {}; const riskSegs = [[], [], []]; const shut = [], cutOff=[];
  for (let s = 0; s < segU.length; s++) {
    const u = segU[s], v = segV[s];
    if (px(u) < -20 && px(v) < -20 || px(u) > W + 20 && px(v) > W + 20 || py(u) < -20 && py(v) < -20 || py(u) > H + 20 && py(v) > H + 20) continue;
    if (blk[u] || blk[v] || segEdges[s].every(k=>closed[k])) { shut.push(s); continue; }
    if(isolated[u] && isolated[v]) {cutOff.push(s); continue;}
    const rk = Math.max(risk[u], risk[v]);
    if (rk > 0) { riskSegs[rk > 4 ? 2 : rk > 2 ? 1 : 0].push(s); continue; }
    const hw = g.highways[hwIdx[segEdges[s][0]]];
    (groups[hw] ||= []).push(s);
  }
  for (const hw of ["service", "residential", "unclassified", "tertiary", "secondary", "primary", "trunk", "motorway"]) {
    if (groups[hw]) lines(groups[hw], hw === "residential" || hw === "service" ? "#252c33" : "#3a444e", Math.min(3, HW_W[hw] * zoom * 0.52));
  }
  lines(riskSegs[0], "#c8941f", 1.6 * zoom * 0.7); lines(riskSegs[1], "#ff8a1f", 1.8 * zoom * 0.7); lines(riskSegs[2], "#ff5a1f", 2 * zoom * 0.7);
  lines(shut, "#ff3b4e", 1.8 * zoom * 0.7, [4, 3]);
  lines(cutOff,"#b890ff",2*zoom*.7);
  if (view.s >= .002) {
    // At overview scales only, thin context markers on screen, with affected
    // sites and services first. Full counts/geometry remain in Impact/Graph.
    const spacing=view.s>=(W<600?.18:.10)?0:W<600?12:8,occupied=new Set();
    const enabledBuildings=$("#showBuildings").checked,enabledServices=$("#showServices").checked;
    for(const priority of [0,1,2])for(const asset of assets){
      if((asset.isolated?0:asset.kind==="building"?2:1)!==priority)continue;
      if(asset.kind==="building"?!enabledBuildings:!enabledServices)continue;
      const x=asset.x*view.s+view.ox,y=asset.y*view.s+view.oy;
      if(x<0||y<0||x>W||y>H)continue;
      if(spacing){const k=Math.floor(x/spacing)+":"+Math.floor(y/spacing);if(occupied.has(k))continue;occupied.add(k);}
      ctx.fillStyle=asset.isolated?"#b890ff":!asset.access.length?"#87919e":asset.kind==="building"?"#648a99":"#f7d184";
      ctx.globalAlpha=asset.isolated?1:asset.kind==="building"?.58:.85;
      ctx.beginPath();ctx.arc(x,y,asset.kind==="building"?(spacing?1.5:2):(spacing?2.8:4),0,7);ctx.fill();
    }ctx.globalAlpha=1;
  }
  // hazards
  for (const h of hazards) {
    if(secondaryPanelOpen&&h.secondary?.type==="smoke"&&h.secondary.parent===hazards.find(p=>p.id===secondaryDialogParent)?.eventKey)continue;
    const [wx, wy] = toXY(h.lat, h.lon);
    const x = wx * view.s + view.ox, y = wy * view.s + view.oy, r = (h.id === selectedHazardId ? previewRadius ?? h.r : h.r) * view.s;
    if(h.kind==="smoke"&&h.curve){
      const {P}=curveXY(h.curve);ctx.beginPath();
      P.forEach(([px,py],n)=>{const sx=px*view.s+view.ox,sy=py*view.s+view.oy;n?ctx.lineTo(sx,sy):ctx.moveTo(sx,sy);});
      ctx.closePath();ctx.fillStyle="rgba(182,193,201,.24)";ctx.fill();
      ctx.strokeStyle="#b9c4cd";ctx.lineWidth=1.5;ctx.setLineDash([5,4]);ctx.stroke();ctx.setLineDash([]);
      continue;
    }
    if (h.curve && (isAreaHazard(h.kind))) {
      const fire = h.kind === "fire";
      const { P } = curveXY(curveEdit?.id === h.id ? curveEdit.curve : h.curve);
      ctx.beginPath();
      P.forEach(([px, py], n) => { const sx = px * view.s + view.ox, sy = py * view.s + view.oy; n ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
      ctx.closePath();
      ctx.fillStyle = h.secondary?"rgba(194,157,101,.30)":fire ? "rgba(255,110,20,.38)" : h.kind === "flood" ? "rgba(38,155,220,.30)" : "rgba(255,59,78,.22)"; ctx.fill();
      ctx.strokeStyle = h.secondary?"#cfaa78":fire ? "#ff8a1f" : h.kind === "flood" ? "#56c9f5" : "#ff3b4e"; ctx.lineWidth = 1.4; ctx.setLineDash(fire ? [] : [6, 4]); ctx.stroke(); ctx.setLineDash([]);
    } else if (isAreaHazard(h.kind)) {
      const fire = h.kind === "fire";
      const gr = ctx.createRadialGradient(x, y, 0, x, y, Math.max(r, 1));
      gr.addColorStop(0, h.secondary?"rgba(194,157,101,.44)":fire ? "rgba(255,90,20,.55)" : h.kind === "flood" ? "rgba(30,145,220,.48)" : "rgba(255,59,78,.30)"); gr.addColorStop(1, h.secondary?"rgba(194,157,101,.12)":fire ? "rgba(255,160,20,.06)" : h.kind === "flood" ? "rgba(38,155,220,.14)" : "rgba(255,59,78,.12)");
      ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
      ctx.strokeStyle = h.secondary?"#cfaa78":fire ? "#ff8a1f" : h.kind === "flood" ? "#56c9f5" : "#ff3b4e"; ctx.lineWidth = 1.2; ctx.setLineDash(fire ? [] : [6, 4]); ctx.stroke(); ctx.setLineDash([]);
    }
  }
  drawCurveEditor();
  drawAnalysisPreview();
  // route
  drawTransport();
  const routeDisplay=routeDisplayGeometry();
  const showBase = route?.reachable && baseline && baseline.reachable && hazards.length && baseline.nodes.join() !== route.nodes.join();
  if (showBase) { const shown=new Set(routeDisplay.roadStrokes.flatMap(r=>r.keys));const remaining=(baseline.ks??[]).filter(k=>!shown.has(roadGeometryKey(k)));if(remaining.length)lines([...new Set(remaining.map(k=>edgeSeg[k]))],"#b7c4d4",3,[3,6]); }
  drawRouteOptions(routeDisplay);
  if (origin >= 0 && blk[origin]) { ctx.beginPath(); ctx.arc(px(origin), py(origin), 15, 0, 7); ctx.strokeStyle = "#ff3fa4"; ctx.lineWidth = 2.5; ctx.stroke(); }
  // At regional scales, replace overlapping exit labels with a single study-area pin.
  if (view.s < .002) {
    const [wx,wy]=toXY(...territory.center), x=wx*view.s+view.ox, y=wy*view.s+view.oy;
    ctx.fillStyle="#3ea6ff"; ctx.beginPath(); ctx.arc(x,y,6,0,7); ctx.fill();
    ctx.font="bold 13px sans-serif"; ctx.textAlign="left"; ctx.textBaseline="middle";
    ctx.strokeStyle="#0b0f14"; ctx.lineWidth=4; ctx.strokeText(`${territory.label} · study area`,x+10,y);
    ctx.fillStyle="#fff"; ctx.fillText(`${territory.label} · study area`,x+10,y);
    drawMapFocus();
    drawScale(); drawRouteLabels(routeDisplay.options); return;
  }
  // Keep the exit names readable over both bright streets and satellite imagery.
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const e of exits) {
    const x = px(e.i), y = py(e.i);
    if (x < -8 || x > W + 8 || y < -8 || y > H + 8) continue;
    const best = route?.t === e.i;
    const color = best ? "#35d07f" : "#1d8a57";
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y, best ? 8 : 6, 0, 7); ctx.fill();
    ctx.strokeStyle = "#0b0f14"; ctx.lineWidth = 2; ctx.stroke();

    if(best||view.s>=(W<600?.18:.10)){
      const name=e.name==="Unnamed road"?(best?"Selected exit":(e.side?e.side+" exit":"Model exit")):e.name;
      mapContextLabels.push({x,y,text:name,priority:best?4:1});
    }
  }
  if (origin >= 0) { ctx.fillStyle = "#3ea6ff"; ctx.beginPath(); ctx.arc(px(origin), py(origin), 8, 0, 7); ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2.5; ctx.stroke(); }
  if (dest >= 0) { ctx.font = "20px sans-serif"; ctx.textAlign = "center"; ctx.fillText("🏁", px(dest), py(dest) - 4); }
  drawHazardMarkers();
  drawMapFocus();
  drawScale();
  drawRouteLabels(routeDisplay.options);
  drawContextLabels();
  drawHazardDraft();
  if (hover && !pendingPlacement && !secondaryPanelOpen&&!selectedHazardId && isAreaHazard(tool)&&areaShape==="circle") {
    ctx.beginPath(); ctx.arc(hover.x, hover.y, +$("#radius").value * view.s, 0, 7);
    ctx.strokeStyle = "#ffffff88"; ctx.setLineDash([4, 4]); ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
  }
}

// Compact colored labels use the rendered lane, not the undisplaced road centerline.
function drawRouteLabels(options){
  const ids={"road-1":"#roadRouteLabel","road-2":"#roadRouteLabel2","road-3":"#roadRouteLabel3",rail:"#railRouteLabel",blocked:"#blockedRouteLabel"};
  const placed=[];
  for(const id of Object.keys(ids))$(ids[id]).hidden=true;
  if(view.s<.002||W<170||H<145||!$("#mapEditor").hidden||restorationPreview)return;
  // Prioritize rail then the numbered roads, but prefer their unique stretches.
  const sorted=[...options].sort((a,b)=>Number(b.id==="rail")-Number(a.id==="rail"));
  for(const o of sorted){
    const e=$(ids[o.id]),n=Number(o.id.slice(-1)),r=roadOptions[n-1];
    const dep=railDependency();
    const label=o.id==="rail"?(dep?.shares_road_segments?"Rail · shared road":"Rail · theoretical"):o.id==="blocked"?"Road · blocked":n+" · "+(r.time/60).toFixed(1)+" min";
    const full=o.id==="rail"?("Theoretical road–rail route; service availability unknown"+(dep?.shares_road_segments?"; shares road segments":"")):o.id==="blocked"?"Blocked road path; not safe":"Road "+n+" · "+(r.time/60).toFixed(1)+" min";
    e.textContent=label;e.setAttribute("aria-label",full);e.setAttribute("title",full);
    e.setAttribute("aria-pressed",String(selectedRouteOption===o.id));e.style.setProperty?.("--route-color",ROUTE_COLORS[o.id]);
    e.onclick=()=>{selectedRouteOption=selectedRouteOption===o.id?null:o.id;draw();};
    ctx.save();ctx.font="650 11px sans-serif";const half=Math.ceil(ctx.measureText(label).width/2)+11;ctx.restore();const candidates=[];
    for(const run of o.runs){
      if(o.id==="rail"&&run.mode!=="rail")continue;
      const segments=run.pieces??(run.points??[]).slice(1).map((b,i)=>({a:run.points[i],b,shared:false}));
      for(const {a,b,shared} of segments){
        const dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);if(len<.5)continue;
        for(const t of [.5,.2,.8]){
          const ax=a[0]+dx*t,ay=a[1]+dy*t;
          if(ax<5||ax>W-5||ay<57||ay>H-76)continue;
          for(const d of [22,-22,35,-35,49,-49]){
            const x=ax-dy/len*d,y=ay+dx/len*d;
            if(x<half+5||x>W-half-(y>H-195?61:5)||y<60||y>H-83)continue;
            candidates.push({x,y,ax,ay,score:Math.hypot(x-W*.46,y-H*.46)+Math.abs(d)*2+(shared?85:0)});
          }
        }
      }
    }
    candidates.sort((a,b)=>a.score-b.score);
    const rect=c=>({x:c.x-half-5,y:c.y-24,w:2*half+10,h:48});
    const c=candidates.find(c=>!mapLabelRects.some(p=>labelIntersects(rect(c),p))&&!placed.some(p=>Math.abs(p.x-c.x)<p.half+half+10&&Math.abs(p.y-c.y)<48));
    if(!c)continue;
    placed.push({...c,half});mapLabelRects.push(rect(c));e.style.left=c.x+"px";e.style.top=c.y+"px";e.hidden=false;
    // A leader and anchor dot link each chip to the corresponding colored lane.
    ctx.save();ctx.globalAlpha=selectedRouteOption&&selectedRouteOption!==o.id?0.5:1;
    ctx.setLineDash([]);ctx.strokeStyle=ROUTE_COLORS[o.id];ctx.lineWidth=1.1;
    const bx=Math.max(c.x-half,Math.min(c.x+half,c.ax)),by=Math.max(c.y-12,Math.min(c.y+12,c.ay));
    ctx.beginPath();ctx.moveTo(c.ax,c.ay);ctx.lineTo(bx,by);ctx.stroke();
    ctx.fillStyle=ROUTE_COLORS[o.id];ctx.beginPath();ctx.arc(c.ax,c.ay,2.4,0,Math.PI*2);ctx.fill();ctx.restore();
  }
}

/* ---------- picking ---------- */
function nearJunction(sx, sy, maxPx = 28) {
  const [wx, wy] = toWorld(sx, sy), r = maxPx / view.s;
  let best = -1, bd = r * r;
  const c0 = Math.floor((wx - r) / CS), c1 = Math.floor((wx + r) / CS), r0 = Math.floor((wy - r) / CS), r1 = Math.floor((wy + r) / CS);
  for (let a = c0; a <= c1; a++) for (let b = r0; b <= r1; b++) for (const i of GRID.get(a * 100000 + b) || []) {
    const d = (X[i] - wx) ** 2 + (Y[i] - wy) ** 2; if (d < bd) { bd = d; best = i; }
  }
  return best;
}
function nearSegment(sx, sy, maxPx = 14) {
  const [wx, wy] = toWorld(sx, sy), r = Math.max(maxPx / view.s, 40);
  const seen = new Set(); let best = -1, bd = (maxPx / view.s) ** 2;
  const c0 = Math.floor((wx - r) / CS), c1 = Math.floor((wx + r) / CS), r0 = Math.floor((wy - r) / CS), r1 = Math.floor((wy + r) / CS);
  for (let a = c0; a <= c1; a++) for (let b = r0; b <= r1; b++) for (const i of GRID.get(a * 100000 + b) || []) for (const s of segOf[i]) {
    if (seen.has(s)) continue; seen.add(s);
    const x1 = X[segU[s]], y1 = Y[segU[s]], x2 = X[segV[s]], y2 = Y[segV[s]], dx = x2 - x1, dy = y2 - y1;
    const t = Math.max(0, Math.min(1, ((wx - x1) * dx + (wy - y1) * dy) / (dx * dx + dy * dy || 1)));
    const d = (x1 + t * dx - wx) ** 2 + (y1 + t * dy - wy) ** 2; if (d < bd) { bd = d; best = s; }
  }
  return best;
}
function nearHazard(sx, sy) {
  let best = null, distance = 20;
  for (const hazard of hazards) {
    const [x, y] = hazardMarkerPoint(hazard);
    const candidate = Math.hypot(x - sx, y - sy);
    if (candidate <= distance) { distance = candidate; best = hazard; }
  }
  if(best)return best;
  const [wx,wy]=toWorld(sx,sy);let smallest=Infinity;
  for(const h of hazards){if(!isAreaHazard(h.kind)&&h.kind!=="smoke")continue;let contains=false,area=0;if(h.curve){const {P}=curveXY(h.curve);contains=inPolygon(P,wx,wy);area=polyAreaHa(P);}else{const [x,y]=toXY(h.lat,h.lon);contains=Math.hypot(wx-x,wy-y)<=h.r;area=Math.PI*h.r*h.r/10000;}if(contains&&area<smallest){smallest=area;best=h;}}
  return best;
}

/* ---------- custom shape editing (Pen-style closed curve) ---------- */
let areaShape = "circle", penDraft = null, curveEdit = null, curveDrag = null;
const selectedCurveHazard = () => secondaryPanelOpen?null:hazards.find((h) => h.id === selectedHazardId && h.curve&&h.kind!=="smoke");
const toScreen = ([x, y]) => [x * view.s + view.ox, y * view.s + view.oy];
const liveCurve = (hz) => (curveEdit?.id === hz.id ? curveEdit.curve : hz.curve);
function drawCurveEditor() {
  if ($("#mapEditor").hidden) return;
  ctx.save();
  if (penDraft) {
    const pts = penDraft.pts.map(([la, lo]) => toScreen(toXY(la, lo)));
    ctx.strokeStyle = penDraft.kind === "fire" ? "#ff8a1f" : penDraft.kind === "flood" ? "#56c9f5" : "#ff3b4e"; ctx.lineWidth = 1.6; ctx.setLineDash([5, 4]);
    ctx.beginPath(); pts.forEach(([x, y], n) => (n ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    if(penDraft.pts.length>=3){const curve=draftAreaCurve(penDraft);ctx.beginPath();curveXY(curve).P.forEach(([x,y],n)=>{const [sx,sy]=toScreen([x,y]);n?ctx.lineTo(sx,sy):ctx.moveTo(sx,sy);});ctx.closePath();ctx.fillStyle=pendingSecondaryDamage?"rgba(194,157,101,.20)":"rgba(125,194,249,.15)";ctx.fill();ctx.stroke();}
    if(hover&&penDraft.pts.length<3){ctx.beginPath();ctx.moveTo(...pts.at(-1));ctx.lineTo(hover.x,hover.y);ctx.stroke();}ctx.setLineDash([]);
    pts.forEach(([x, y], n) => { ctx.fillStyle = "#fff"; ctx.strokeStyle = "#4a90ff"; ctx.lineWidth = 2; ctx.beginPath(); ctx.rect(x - (n ? 4 : 6), y - (n ? 4 : 6), n ? 8 : 12, n ? 8 : 12); ctx.fill(); ctx.stroke(); });
  }
  const hz = selectedCurveHazard();
  if (hz) {
    const { A, H } = curveXY(liveCurve(hz));
    A.forEach((a, i) => {
      const [ax, ay] = toScreen(a);
      if (H[i]) for (const sg of [1, -1]) {
        const [hx, hy] = toScreen([a[0] + sg * H[i][0], a[1] + sg * H[i][1]]);
        ctx.strokeStyle = "#4a90ff"; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(hx, hy); ctx.stroke();
        ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(hx, hy, 4.5, 0, 7); ctx.fill(); ctx.stroke();
      }
      ctx.fillStyle = H[i] ? "#4a90ff" : "#fff"; ctx.strokeStyle = "#4a90ff"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.rect(ax - 5, ay - 5, 10, 10); ctx.fill(); ctx.stroke();
    });
  }
  ctx.restore();
}
function curveHit(pt) {
  const hz = selectedCurveHazard();
  if (!hz) return null;
  const { A, H } = curveXY(liveCurve(hz));
  for (let i = 0; i < A.length; i++) { const [x, y] = toScreen(A[i]); if (Math.hypot(x - pt.x, y - pt.y) <= 11) return { type: "anchor", i, id: hz.id }; }
  for (let i = 0; i < A.length; i++) if (H[i]) for (const sg of [1, -1]) {
    const [x, y] = toScreen([A[i][0] + sg * H[i][0], A[i][1] + sg * H[i][1]]);
    if (Math.hypot(x - pt.x, y - pt.y) <= 10) return { type: "handle", i, sg, id: hz.id };
  }
  return null;
}
function dragCurve(d, pt) {
  const curve = structuredClone(d.base), a = curve.anchors[d.i];
  if (d.type === "anchor") a.p = fromXY(...toWorld(pt.x, pt.y));
  else { const [ax, ay] = toXY(a.p[0], a.p[1]), [wx, wy] = toWorld(pt.x, pt.y); a.h = [d.sg * (wx - ax), d.sg * (wy - ay)]; }
  return curve;
}
function editCurveAnchor(d, shift) {
  const hz = hazards.find((h) => h.id === d.id), curve = structuredClone(hz.curve);
  if (shift) { if (curve.anchors.length <= 3) { setMapHint("A shape needs at least 3 points."); return; } curve.anchors.splice(d.i, 1); }
  else { const a = curve.anchors[d.i]; a.h = a.h ? null : smoothHandles(curve.anchors.map((x) => x.p))[d.i].h; }
  updateCurve(d.id, curve);
}
function addCurveAnchor(sx, sy) { // click on the outline of the selected custom shape inserts a point
  const hz = selectedCurveHazard();
  if (!hz) return false;
  const { P } = curveXY(hz.curve);
  let best = null, bd = 10;
  for (const q2 of P) { const [x, y] = toScreen(q2); const d = Math.hypot(x - sx, y - sy); if (d < bd) { bd = d; best = q2; } }
  if (!best) return false;
  const curve = structuredClone(hz.curve), at = best[2] + 1;
  curve.anchors.splice(at, 0, { p: fromXY(best[0], best[1]), h: null });
  curve.anchors[at].h = smoothHandles(curve.anchors.map((x) => x.p))[at].h;
  updateCurve(hz.id, curve);
  return true;
}
function syncPenControls(){const box=$("#shapeDraftControls");box.hidden=!penDraft;$("#shapeControl").hidden=!!penDraft||!isAreaHazard(tool);$("#undoShapePoint").disabled=!penDraft?.pts.length;$("#closeShape").disabled=(penDraft?.pts.length??0)<3;syncHazardEditor();}
function penClick(sx, sy) {
  const [la, lo] = fromXY(...toWorld(sx, sy));
  if (!penDraft) { penDraft = { kind:pendingSecondaryDamage?"zone":tool,shape:pendingSecondaryDamage?.shape??areaShape,pts: [[la, lo]] };syncPenControls();draw();return; }
  const [fx, fy] = toScreen(toXY(...penDraft.pts[0]));
  if (penDraft.pts.length >= 3 && Math.hypot(fx - sx, fy - sy) <= 14){setMapHint("Use Apply area to confirm the outline.");return;}
  if(penDraft.pts.length>=60){setMapHint("Maximum 60 points. Apply the area or undo a point.");return;}
  const [lx,ly]=toScreen(toXY(...penDraft.pts.at(-1)));if(Math.hypot(lx-sx,ly-sy)<7)return;
  penDraft.pts.push([la,lo]);syncPenControls();draw();
}
function draftAreaCurve(draft){return {anchors:draft.shape==="curve"?smoothHandles(draft.pts):draft.pts.map(p=>({p,h:null}))};}
function finishPen() {
  if (!penDraft || penDraft.pts.length < 3) return;
  const curve = draftAreaCurve(penDraft), kind=penDraft.kind,damage=pendingSecondaryDamage;
  if(!validCurve(curve)||polyAreaHa(curveXY(curve).P)<.0001){setMapHint("Draw an area with at least three distinct, non-collinear points.");return;}
  try{
    const i=snap(curveCentre(curve));
    const id=damage?addFloodDamage(damage.parent,damage.type,{i,radius:damage.radius,curve}):(()=>{markCustomScenario();return addHazard(kind,i,0,undefined,undefined,curve);})();
    penDraft=null;pendingSecondaryDamage=null;tool=null;syncPenControls();selectHazard(hazards.find(h=>h.id===id));
  }catch(e){setMapHint(String(e?.message??"Unable to apply area"));return;}
  if(damage)hideEditorMapHint();
  else setMapHint("Drag points or handles. Tap the outline to add a point, tap a point to switch smooth or corner, Shift+tap deletes it.");
  draw();
}

/* ---------- interaction ---------- */
let hover = null, drag = null;
const HINTS = {
  fire: "Tap to place a fire. The entire circle is closed.",
  zone: "Tap to close an area.",
  flood: "Tap to place a modeled flooded area.",
  fireCurve: "Tap to outline the fire, then Apply area.",
  zoneCurve: "Tap to outline the closed area, then Apply area.",
  floodCurve: "Tap to outline the flooded area, then Apply area.",
  road: "Tap a segment to close it in both directions.",
};
function selectTool(t) {
  secondaryPanelOpen=false;cancelSecondaryPlacement();
  selectHazard(null);
  penDraft = null; curveEdit = null;syncPenControls();
  tool = t;
  document.querySelectorAll(".tool[data-tool]").forEach((button) => {
    const active = button.dataset.tool === t;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const areaTool = isAreaHazard(t);
  $("#shapeControl").hidden = !areaTool;
  $("#radiusControl").hidden = !areaTool || areaShape !== "circle";
  if(!t&&!$("#mapEditor").hidden)hideEditorMapHint();
  else setMapHint((areaTool && areaShape !== "circle" ? HINTS[t + "Curve"] : HINTS[t]) || "Tap or click the map to set your position.");
  syncHazardEditor();draw();
}

function setEditing(editing) {
  if(!editing){secondaryPanelOpen=false;cancelSecondaryPlacement();}
  resetMapGesture();
  if ($("#mapEditor").hidden === !editing) return;
  const launch = $("#editMap");
  closeMapMenus();
  $("main").classList.toggle("is-editing", editing);
  $("#mapEditor").hidden = !editing;
  launch.setAttribute("aria-expanded", String(editing));
  hover = null;
  selectTool(null);
  resize();
  (editing ? $("#finishEdit") : launch).focus();
}
document.querySelectorAll(".tool[data-tool]").forEach((b) => (b.onclick = () => selectTool(b.dataset.tool)));
document.querySelectorAll("[data-shape]").forEach((b) => (b.onclick = () => {
  if(pendingSecondaryDamage){pendingSecondaryDamage.shape=b.dataset.shape;pendingPlacement=null;penDraft=null;hideEditorMapHint();syncPenControls();draw();return;}
  areaShape = b.dataset.shape; penDraft = null;
  document.querySelectorAll("[data-shape]").forEach((o) => { o.classList.toggle("active", o === b); o.setAttribute("aria-pressed", String(o === b)); });
  selectTool(tool);
}));
$("#radius").oninput = (e) => { $("#radiusVal").textContent = e.target.value + " m"; draw(); };
$("#selectedRadius").oninput = (event) => {
  previewRadius = Number(event.target.value);
  $("#selectedRadiusValue").textContent = previewRadius + " m";
  redraw();
};
$("#selectedRadius").onchange = (event) => {
  previewRadius = null;
  resizeHazard(selectedHazardId, Number(event.target.value));
};


const ptrs = new Map(); let pinch = null, curvePointer = null, mapPinch = null;
function resetMapGesture() {mapPinch?.reset();resetMapPointers();}
function resetMapPointers() {
  const ids = [...ptrs.keys(),curvePointer].filter(id=>id!==null);
  ptrs.clear(); pinch=null; drag=null; curveDrag=null; curveEdit=null; curvePointer=null;
  for(const id of ids) if(cv.hasPointerCapture?.(id)) { try {cv.releasePointerCapture(id);} catch {} }
}
const pdist = () => { const [a, b] = [...ptrs.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
const mapPoint = (event) => {
  const rect = cv.getBoundingClientRect();
  return {x: event.clientX - rect.left, y: event.clientY - rect.top};
};
cv.addEventListener("pointerdown", (e) => {
  if (mapPinch?.active() || !studyBounds || e.button !== 0) return;
  if(e.isPrimary && (ptrs.size || curvePointer!==null)) resetMapGesture();
  if(ptrs.size>=2 || curvePointer!==null) return;
  closeMapMenus();
  const point = mapPoint(e);
  const hit = $("#mapEditor").hidden || ptrs.size ? null : curveHit(point);
  if (hit) { cv.setPointerCapture(e.pointerId); curvePointer=e.pointerId; curveDrag = { ...hit, start: point, moved: false, shift: e.shiftKey, base: structuredClone(hazards.find((h) => h.id === hit.id).curve) }; return; }
  cv.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, point);
  if (ptrs.size === 2) { const p = pdist(); pinch = { d: p.d, s: view.s, ox: view.ox, oy: view.oy, x: p.x, y: p.y }; drag = null; }
  else if (ptrs.size === 1) drag = { ...point, ox: view.ox, oy: view.oy, moved: false };
});
cv.addEventListener("pointermove", (e) => {
  if (mapPinch?.active() || !studyBounds) return;
  const point = mapPoint(e);
  hover = point;
  if (curveDrag) {
    if(e.pointerId!==curvePointer)return;
    if (Math.hypot(point.x - curveDrag.start.x, point.y - curveDrag.start.y) > 4) curveDrag.moved = true;
    if (curveDrag.moved) curveEdit = { id: curveDrag.id, curve: dragCurve(curveDrag, point) };
    redraw(); return;
  }
  if (penDraft) redraw();
  if(!ptrs.has(e.pointerId)) { if(!ptrs.size)tip(e); return; }
  ptrs.set(e.pointerId, point);
  if (pinch && ptrs.size === 2) {
    view = pinchCamera(pinch,pdist(),zoomScale); keepStudyInView(); redraw(); return;
  }
  if (drag) { const dx = point.x - drag.x, dy = point.y - drag.y; if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true; if (drag.moved) { view.ox = drag.ox + dx; view.oy = drag.oy + dy; keepStudyInView(); } }
  else tip(e);
  redraw();
});
cv.addEventListener("pointerup", (e) => {
  if (mapPinch?.active()) return;
  if (curveDrag) {
    if(e.pointerId!==curvePointer)return;
    curvePointer=null;
    const d = curveDrag; curveDrag = null;
    const edited = curveEdit; curveEdit = null;
    if (d.moved && edited) updateCurve(d.id, edited.curve); else editCurveAnchor(d, d.shift && d.type === "anchor");
    draw(); return;
  }
  if(!ptrs.has(e.pointerId))return;
  ptrs.delete(e.pointerId);
  if (pinch) {
    pinch=null; drag=null;
    if(ptrs.size===1){const p=ptrs.values().next().value;drag={...p,ox:view.ox,oy:view.oy,moved:true};}
    return;
  }
  const d = drag; drag = null; if (d && !d.moved) { const {x, y} = mapPoint(e); click(x, y); }
});
const cancelMapPointer=e=>{if(ptrs.has(e.pointerId)||curvePointer===e.pointerId)resetMapPointers();};
cv.addEventListener("pointercancel",cancelMapPointer);
cv.addEventListener("lostpointercapture",cancelMapPointer);
window.addEventListener("blur",resetMapGesture);
document.addEventListener("visibilitychange",()=>{if(document.hidden)resetMapGesture();});
document.addEventListener("pointerdown",e=>{if(!mapPinch?.active()&&e.target!==cv && e.isPrimary)resetMapGesture();},true);
window.addEventListener("pointerup",cancelMapPointer);
window.addEventListener("pointercancel",cancelMapPointer);
cv.addEventListener("pointerleave", () => { hover = null; $("#tip").hidden = true; draw(); });
$("#stage").addEventListener("wheel", (e) => {
  if (!studyBounds || (e.target!==cv&&!e.ctrlKey)) return;
  e.preventDefault(); const f = Math.exp(-e.deltaY * 0.0015);
  const {x, y} = mapPoint(e);
  zoomAt(x, y, f); redraw();
}, { passive: false });
function tip(e) {
  const s = ["road", "origin"].includes(tool) ? nearSegment(e.offsetX, e.offsetY) : -1, t = $("#tip");
  if (s >= 0) { const k = segEdges[s][0]; t.hidden = false; t.textContent = `${ename[k] || "unnamed road"} · ${g.highways[hwIdx[k]]}`; t.style.left = e.offsetX + 12 + "px"; t.style.top = e.offsetY + 12 + "px"; }
  else t.hidden = true;
}
function click(sx, sy) {
  if (!X) return;
  if ($("#mapEditor").hidden) {
    if (restorationPreview) return;
    if (view.s < .002) { setMapHint("Zoom in to place your position."); return; }
    const start = nearJunction(sx, sy, 50);
    if (start < 0) { setMapHint("Tap closer to a mapped road."); return; }
    mapFocus = null;
    origin = start;
    update();
    setMapHint("Position set. Tap the map to move it.");
    return;
  }
  if(secondaryPanelOpen){aimSmoke(sx,sy);return;}
  if(pendingSecondaryDamage){if(pendingSecondaryDamage.type!=="bridge_damage"&&pendingSecondaryDamage.shape!=="circle"){if(view.s<.002){setMapHint("Zoom in before drawing damage.");return;}penClick(sx,sy);}else placeSecondaryDamage(sx,sy);return;}
  if (penDraft) { penClick(sx, sy); return; }
  if (selectedCurveHazard() && addCurveAnchor(sx, sy)) return;
  const hazard = nearHazard(sx, sy);
  if (!tool&&(hazard || selectedHazardId)) {
    selectHazard(hazard);
    draw();
    return;
  }
  if (!tool) return;
  if (view.s < .002) { setMapHint(`Zoom to ${territory.label} or use Fit study area to edit the scenario.`); return; }
  const rad = +$("#radius").value;
  if (areaShape !== "circle" && isAreaHazard(tool)) { penClick(sx, sy); return; }
  if (tool === "road") { const s = nearSegment(sx, sy, 18); if (s >= 0) showPlacement(segU[s],segEdges[s]);else setMapHint("Tap closer to a mapped road segment.");return; }
  const i = nearJunction(sx, sy, 40); if (i < 0){setMapHint("Tap closer to a mapped road node.");return;}
  showPlacement(i);
}

/* ---------- scenarios ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function nearestTo(lat, lon) { const [x, y] = toXY(lat, lon); let b = 0, bd = Infinity; for (let i = 0; i < N; i++) { const d = (X[i] - x) ** 2 + (Y[i] - y) ** 2; if (d < bd) { bd = d; b = i; } } return b; }

$("#clearEditorHazards").onclick = () => {
  if (!hazards.length) return;
  markCustomScenario();
  selectTool(null);
  clearHazards();
  setMapHint("All obstacles cleared.");
};
$("#removeSelected").onclick = () => {
  const id = selectedHazardId;
  selectHazard(null);
  if (id) removeHazard(id);
};
/* ---------- scenarios, places, share link ---------- */
const snap = (pt) => nearestTo(pt[0], pt[1]);
function namedRoadEdges(name, near, rad) {
  const edges = [];
  if (!name) return edges;
  for (let k = 0; k < E; k++) if (ename[k] === name && Math.hypot(X[eu[k]] - X[near], Y[eu[k]] - Y[near]) < rad) edges.push(k);
  return edges;
}
function closeByName(name, near, rad) {
  const ks = namedRoadEdges(name, near, rad);
  if (!ks.length) return;
  addHazard("road", eu[ks[Math.floor(ks.length / 2)]], 0, ks, `Closed: ${name}`);
}
function focusOn(nodes, pad = 2500) {
  focusPoints(nodes.map((i) => [X[i], Y[i]]), pad);
}
function focusPoints(points, pad) {
  if (!points.length) return;
  let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  for (const [x, y] of points) {
    a = Math.min(a, x); b = Math.max(b, x);
    c = Math.min(c, y); d = Math.max(d, y);
  }
  a -= pad; b += pad; c -= pad; d += pad;
  const s = Math.min(W / (b - a), H / (d - c));
  view = { s, ox: W / 2 - ((a + b) / 2) * s, oy: H / 2 - ((c + d) / 2) * s };
}
let curScn = null, scenarioTemplate = null, initialSetup, pendingSession=null;
function markCustomScenario() {
  if (!curScn) return;
  curScn = null;
}

// Preset effects use stable IDs so provenance and session/share state survive reload.
function presetDefinitions(sc){
  const defs=sc.hazards??[],primaries=defs.filter(h=>!h.secondary),parents=primaries.filter(h=>h.eventKey).map(h=>({id:h.eventKey,kind:h.kind}));
  if(new Set(parents.map(h=>h.id)).size!==parents.length)throw Error("Duplicate preset event key");
  const effects=defs.filter(h=>h.secondary).map(h=>h.secondary);
  for(const h of primaries)if(h.smoke){
    if(h.kind!=="fire"||!h.eventKey||!h.label)throw Error("Invalid preset smoke source");
    effects.push({id:h.eventKey+"-smoke",parent:h.eventKey,parentLabel:h.label,type:"smoke",params:SH.validateSmoke(h.smoke)});
  }
  SH.validateEffects(effects,parents);
  for(const h of defs)if(h.secondary&&!parents.some(p=>p.id===h.secondary.parent))throw Error("Missing preset damage source");
  return {primaries,damage:defs.filter(h=>h.secondary),smoke:effects.filter(e=>e.type==="smoke")};
}
function framePreset(sc){
  if(!Number.isFinite(sc?.viewRadius)||origin<0)return false;
  const points=[[X[origin],Y[origin]]],radius=Math.max(1500,Math.min(8000,sc.viewRadius));
  for(const h of hazards){
    const p=toXY(h.lat,h.lon);
    if(h.curve)points.push(...curveXY(h.curve).A);
    else if(isAreaHazard(h.kind)){points.push([p[0]-h.r,p[1]-h.r],[p[0]+h.r,p[1]+h.r]);}
    else if(h.kind==="road"){for(const k of h.ks??[])if(k>=0){points.push([X[eu[k]],Y[eu[k]]],[X[ev[k]],Y[ev[k]]]);}}
  }
  for(const r of roadOptions)for(const i of r.nodes??[])if(Math.hypot(X[i]-X[origin],Y[i]-Y[origin])<=radius)points.push([X[i],Y[i]]);
  focusPoints(points,Math.max(500,radius*.14));return true;
}
function loadScenario(sc) {
  const planned=presetDefinitions(sc);
  if(!$("#mapEditor").hidden)setEditing(false);
  dependencySelection = null;
  graphRevision=undefined; graphProjection=undefined; segmentIndexById.clear(); graphBuildToken++; graphPositions=new Map(); disposeGraphRenderer();resetGraphFallback(); renderedDependency=undefined; $("#dependencyGraph").hidden=true;
  mapFocus = null;
  origin = -1;
  dest = -1;
  scenarioTemplate = sc;
  curScn = sc;
  clearHazards();
  hazardScenario = sc;
  origin = sc.origin ? snap(sc.origin) : -1;
  const pts = origin >= 0 ? [origin] : [];
  for (const h of planned.primaries) {
    const i=snap(h.at);pts.push(i);
    const meta={eventKey:h.eventKey};
    if(h.kind==="roadname")closeByName(h.name,i,h.r||3000);
    else if(h.kind==="road")addHazard("road",i,0,h.ks,undefined,undefined,h.label,meta);
    else addHazard(h.kind,i,h.curve?0:h.r||450,undefined,undefined,h.curve,h.label,meta);
  }
  // Hypothetical children are not observations from the historical source.
  hazardScenario=null;
  for(const h of planned.damage){
    const i=snap(h.at);pts.push(i);
    addHazard(h.kind,i,h.kind==="road"||h.curve?0:h.r||450,h.ks,undefined,h.curve,h.label,{secondary:h.secondary});
  }
  for(const effect of planned.smoke){
    const parent=hazards.find(h=>h.eventKey===effect.parent);
    if(!parent)throw Error("Preset smoke source missing");
    const curve=sourceSmokeCurve(parent,effect.params);
    addHazard("smoke",snap([parent.lat,parent.lon]),0,[-1],undefined,curve,"Smoke · "+parent.label,{secondary:effect});
  }
  showScenarioMeta(sc);
  update();
  if(framePreset(sc)){}
  else if (pts.length) focusOn(pts, Math.max(3000, ...sc.hazards.map((h) => curveExtent(h.curve) || (h.r || 0) * 1.5)));
  else focusOn([snap(territory.center)], 3000);
  setMapHint("Tap or click the map to set your position.");
  draw();
}

function shareState() {
  const h = hazards.map((x) => ({ kind: x.kind, at: [x.lat, x.lon], r: x.r, curve: x.curve ?? undefined, ks: x.kind === "road" ? x.ks : undefined, label: x.label.replace(/ \(\d+\)$/, ""), ...(x.eventKey?{eventKey:x.eventKey}:{}),...(x.secondary?{secondary:x.secondary}:{}) }));
  const o = origin >= 0 ? [g.nodes[origin][1], g.nodes[origin][2]] : null, d = dest >= 0 ? [g.nodes[dest][1], g.nodes[dest][2]] : null;
  return btoa(unescape(encodeURIComponent(JSON.stringify({ v: 2, t: territory.territoryId, dv: territory.datasetVersion, o, d, h, preset: curScn?.id, template: curScn ? undefined : scenarioTemplate?.id }))));
}
function applyShared(code, sessionMetadata=null) {
  if (code.length > 200000) throw new Error("Scenario link is too large");
  const st = JSON.parse(decodeURIComponent(escape(atob(code))));
  if (!st || typeof st !== "object") throw new Error("Invalid scenario link");
  // Links name their territory. A link for another territory reloads that territory first; legacy links (no `t`) were Paradise-only.
  const linkTerritory = st.t ?? "paradise";
  if (typeof linkTerritory !== "string" || !catalog.territories.some((t) => t.id === linkTerritory)) throw new Error("Unknown territory in link");
  if (linkTerritory !== territory.territoryId) { location.replace(`${location.pathname}?t=${linkTerritory}#s=${code}`); return false; }
  // Edge indexes only mean something for the dataset version they were saved with; legacy links predate versions.
  // Metadata-only revisions can explicitly retain exactly the same road-index mapping.
  const sameVersion = st.dv === territory.datasetVersion || territory.compatibleRoadVersions?.includes(st.dv);
  const validPoint = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
    && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180;
  const validHazard = (h) => h && ["road", "junction", "fire", "zone", "flood","smoke"].includes(h.kind) && (h.kind !== "road" || sameVersion)
    && validPoint(h.at) && Number.isFinite(h.r) && h.r >= 0 && h.r <= 1500
    && (h.curve === undefined || (isAreaHazard(h.kind)||h.kind==="smoke") && validCurve(h.curve))
    && (h.label === undefined || typeof h.label === "string" && h.label.length <= 200)
    && (h.kind !== "road" || Array.isArray(h.ks) && h.ks.length <= E
        && h.ks.every((k) => Number.isInteger(k) && k >= 0 && k < E));
  if ([st.o, st.d].some((p) => p !== null && !validPoint(p))
      || !Array.isArray(st.h) || st.h.length > 50 || !st.h.every(validHazard)) {
    throw new Error("Invalid scenario link");
  }
  const primary=st.h.filter(h=>h.eventKey).map(h=>({id:h.eventKey,kind:h.kind}));
  if(primary.some(x=>typeof x.id!=="string"||!/^[-\w]{1,100}$/.test(x.id))||new Set(primary.map(x=>x.id)).size!==primary.length||st.h.some(h=>h.eventKey&&h.secondary||h.kind==="smoke"&&!h.secondary||h.secondary&&(h.secondary.type==="smoke"?h.kind!=="smoke"||!h.curve:h.secondary.type==="bridge_damage"?h.kind!=="road":h.kind!=="zone")))throw Error("Invalid secondary hazard link");
  const validatedEffects=new Map(SH.validateEffects(st.h.filter(h=>h.secondary).map(h=>h.secondary),primary).map(e=>[e.id,e]));
  for(const h of st.h)if(h.secondary){h.secondary=validatedEffects.get(h.secondary.id);if(h.kind==="smoke"){const parent=st.h.find(p=>p.eventKey===h.secondary.parent);const [,lat,lon]=g.nodes[snap(parent.at)];h.curve=sourceSmokeCurve({lat,lon,curve:parent.curve},h.secondary.params);}}
  curScn = (st.preset && findScenario(st.preset)) || null;
  scenarioTemplate = curScn ?? (st.template && findScenario(st.template)) ?? null;
  showScenarioMeta(curScn);
  clearHazards(); origin = st.o ? snap(st.o) : -1; dest = st.d ? snap(st.d) : -1;
  const pts = origin >= 0 ? [origin] : [];
  for (const [index,h] of st.h.entries()) {
    const i=snap(h.at);pts.push(i);
    const meta=sessionMetadata?.hazards?.[index];
    hazardScenario=meta?findScenario(meta.scenario_id)??null:curScn;
    try {
      const extra={eventKey:h.eventKey,secondary:h.secondary};
      if(h.kind==="road")addHazard("road",i,0,h.ks,h.label,undefined,meta?.label??(h.secondary||h.eventKey?h.label:undefined),extra);
      else addHazard(h.kind,i,h.curve?0:h.r,h.kind==="smoke"?[-1]:undefined,undefined,h.curve,meta?.label??(h.secondary||h.eventKey?h.label:undefined),extra);
    }finally{hazardScenario=null;}
  }
  if(Number.isSafeInteger(sessionMetadata?.hazSeq)&&sessionMetadata.hazSeq>=0)hazSeq=Math.max(hazSeq,sessionMetadata.hazSeq);
  update(); focusOn(pts, 3000); draw();
  return true;
}

/* ---------- basemap controls, locator, scale bar ---------- */
let rafPending = false;
const redraw = () => { if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; draw(); }); } };
function zoomAt(x, y, f) {
  const next = zoomScale(view.s * f);
  f = next/view.s;
  view.ox=x-(x-view.ox)*f; view.oy=y-(y-view.oy)*f; view.s=next;
  keepStudyInView();
}
function zoomBy(f) { zoomAt(W/2,H/2,f); draw(); }
function drawScale() {
  const m0 = 110 / view.s, p = 10 ** Math.floor(Math.log10(m0)), m = [1, 2, 5, 10].map((k) => k * p).filter((v) => v <= m0).pop() || p;
  const el = $("#scale"); el.querySelector("i").style.width = m * view.s + "px"; el.querySelector("b").textContent = m >= 1000 ? m / 1000 + " km" : m + " m";
}
function syncWorkspace({refreshGraph=false}={}) {
  if(!workspace?.active())return;
  if(!panelVisible("assistant")){assistantEvidenceSeq++;window.__agent?.closeSettings?.();}
  if(!panelVisible("impact")&&$("#impactDetailsDialog").open)$("#impactDetailsDialog").close();
  if(centralView()==="map")resize();
  else if(refreshGraph)showGraphMode();
  if(panelVisible("impact"))resilienceUi?.render();
  if(initialSetup!==undefined)window.dispatchEvent(new Event("egress:state"));
}
function closeDesktopPanel(side) {
  workspace.close(side);
  syncWorkspace();
  document.querySelector('#mobileNav [data-view="'+side+'"]')?.focus({preventScroll:true});
}
function navigateTab(view) {
  if(workspace?.active()&&["impact","assistant"].includes(view)&&$("main").dataset[view+"Open"]==="true"){
    closeDesktopPanel(view);return;
  }
  showView(view);
}
function initWorkspace(){
  workspace=createDesktopWorkspace($("main"),(mode,target)=>{
    if($("main").dataset.view==="scenario"||document.body.dataset.library)return;
    if(mode==="mobile"){showView($("main").dataset.view);return;}
    if(mode==="desktop"){showView(target??$("main").dataset.view);if(centralView()==="graph")syncWorkspace({refreshGraph:true});return;}
    syncWorkspace();
  });
  if(!workspace)return;
  for(const side of ["impact","assistant"]){
    $("#close-"+side).onclick=()=>closeDesktopPanel(side);
    $("#expand-"+side).onclick=()=>{workspace.expand(side);syncWorkspace();};
  }
  const current=$("main").dataset.view;
  if(workspace.enabled()&&current!=="scenario")showView(current);
}
function showView(view) {
  if(workspace?.enabled()&&view!=="scenario"&&!document.body.dataset.library){
    const prior=centralView(), before=$("main").dataset.view;
    if(view==="map"||view==="graph"){
      resetMapGesture();
      if(view!=="map"){
        if(evidenceReturn){evidenceReturn=null;$("#evidenceReturn").hidden=true;}
        setEditing(false);if(restorationPreview)clearAnalysisPreview();
      }
      if(resilienceEvidenceOpen)hideResilienceEvidence(false);
      if(view!=="graph"&&prior==="graph"){graphBuildToken++;if($("#graphDetails").open)$("#graphDetails").close();}
    }
    workspace.show(view);
    $("#openScenarios").setAttribute("aria-pressed","false");
    syncWorkspace({refreshGraph:centralView()==="graph"&&(prior!=="graph"||before==="scenario")});
    return;
  }
  workspace?.setCentral(view);
  resetMapGesture();
  if(view!=="assistant")assistantEvidenceSeq++;
  if (view !== "map" && evidenceReturn) { evidenceReturn = null; $("#evidenceReturn").hidden = true; }
  if (view !== $("main").dataset.view && resilienceEvidenceOpen) hideResilienceEvidence(false);
  if(view!=="impact"&&$("#impactDetailsDialog").open)$("#impactDetailsDialog").close();
  if (view !== "map") {
    setEditing(false);
    if (restorationPreview) clearAnalysisPreview();
  }
  $("main").dataset.view = view;
  document.querySelectorAll("#mobileNav button").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.view === view));
  });
  $("#openScenarios").setAttribute("aria-pressed", String(view === "scenario"));
  if (view === "map") resize();
  if (view === "graph") showGraphMode();
  else {graphBuildToken++;if($("#graphDetails").open)$("#graphDetails").close();}
  if(view==="impact")resilienceUi?.render(true);
  if(view!=="assistant")window.__agent?.closeSettings?.();
  if(initialSetup!==undefined)window.dispatchEvent(new Event("egress:state"));
}

function showGraphMode() {
  if (resilienceEvidenceOpen) return;
  updateRelationCanvas();
  renderDependencies();
}

function dependencyTitle({ kind, id, name }) {
  if (kind === "junction") {
    const i = nodeById.get(Number(id));
    if (i === origin) return "Your position";
    if (i !== undefined) {
      const roads = new Set();
      for (let p = outStart[i]; p < outStart[i + 1]; p++) {
        const name = ename[outEdge[p]];
        if (name) roads.add(name);
      }
      if (roads.size) return [...roads].slice(0, 2).join(" / ");
    }
    return "Road node";
  }
  if (kind === "asset") {
    const asset = assets.find((entry) => entry.id === id);
    if (asset) return graphSiteLabel(asset);
  }
  if (kind === "transport") { const n = transport?.nodes.find((x) => x.id === id); if (n) return transportName(n); }
  if (kind === "rail") return "Rail node";
  if (kind === "zone") return "Census area";
  if (kind === "segment" && name) return name.split(" · ")[0];
  return name || "Mapped element";
}

function selectGraphEntity(selection) {
  dependencySelection = selection;
  dependencyPage = 0;
  renderDependencies();
  updateRelationCanvas();
}

function initGraphControls() {
  $("#fitRelations").onclick=()=>graphRenderer?.getCamera().animatedReset({duration:160});
  $("#graphZoomIn").onclick=()=>graphRenderer?.getCamera().animatedZoom({factor:1.5,duration:160});
  $("#graphZoomOut").onclick=()=>graphRenderer?.getCamera().animatedUnzoom({factor:1.5,duration:160});
  $("#dismissGraphTip").onclick=()=>selectGraphEntity(null);
  $("#graphMore").onclick=showGraphDetails;
  $("#dependencyMap").onclick=()=>{const s=dependencySelection;$("#graphDetails").close();if(s)focusDependency(s);};
  $("#graphRetry").onclick=retryGraph;
  $("#graphFallbackKind").onchange=e=>{graphListKind=e.target.value;graphListPage=0;graphListSelection=null;renderGraphList();};
  $("#graphFallbackSearch").oninput=()=>{graphListPage=0;renderGraphList();};
  roadGraph.addEventListener("webglcontextlost",e=>{e.preventDefault();if(!graphFallback)useGraphFallback(graphFallbackModel);},true);
  roadGraph.addEventListener("keydown",event=>{const cam=graphRenderer?.getCamera();if(event.key==="Escape")selectGraphEntity(null);else if(event.key==="+"||event.key==="=")cam?.animatedZoom({factor:1.4,duration:160});else if(event.key==="-")cam?.animatedUnzoom({factor:1.4,duration:160});else return;event.preventDefault();});
  $("#graphDetails").addEventListener("click",event=>{if(event.target===$("#graphDetails"))$("#graphDetails").close();});
}

function initExtras() {
  $("#impactSources").replaceChildren(...sourcesList.filter(({ url }) => /^https?:\/\//.test(url)).map((source) => {
    const item = document.createElement("li"), link = document.createElement("a");
    link.href = source.url;
    link.textContent = [source.title, source.referencePeriod].filter(Boolean).join(" · ");
    item.append(link);
    return item;
  }));
  initGraphControls();
  initAnalysisControls();
  initResilience();
  const stage = $("#stage");
  for (const event of ["pointerup", "pointercancel", "click", "keyup", "wheel"]) {
    stage.addEventListener(event, hideHintAfterInteraction, { passive: true });
  }

  document.querySelectorAll("#mobileNav button").forEach((button) => {
    button.onclick = () => navigateTab(button.dataset.view);
  });
  $("#editMap").onclick = () => { showView("map"); setEditing(true); };
  $("#finishEdit").onclick = () => setEditing(false);
$("#undoShapePoint").onclick=()=>{if(!penDraft)return;penDraft.pts.pop();if(!penDraft.pts.length)penDraft=null;syncPenControls();draw();};
$("#closeShape").onclick=()=>finishPen();
  document.addEventListener("keydown", (event) => {
    if($("#analysisDialog").open||$("#aiSettingsDialog").open||$("#aiHistoryDialog").open )return; // Escape is handled by the native dialog, never by tab navigation.
    if(event.key==="Escape"&&secondaryPanelOpen){event.preventDefault();closeSecondaryPanel();return;}
    if(event.key==="Escape"&&pendingSecondaryDamage){event.preventDefault();returnToDamageSource();return;}
    if(event.key==="Escape"&&pendingPlacement){event.preventDefault();selectTool(null);return;}
    if (event.key === "Enter" && penDraft && !$("#shareDialog").open) { event.preventDefault(); finishPen(); return; }
    if (event.key === "Escape" && penDraft) {event.preventDefault();penDraft = null;syncPenControls();draw();return;}
    if (event.key !== "Escape" || $("#shareDialog").open) return;
    if (restorationPreview && centralView() === "map") { $("#closePreview").click(); }
    else if (!$("#mapEditor").hidden) setEditing(false);
    else if (workspace?.active()&&workspace.expanded()){workspace.expand(workspace.expanded());syncWorkspace();}
    else if (centralView() === "map") closeMapMenus();
    else if ($("main").dataset.view === "assistant") showView("map");
  });
  initAgent({ guidedContext:()=>({secondaryFlood:hazards.some(h=>h.secondary&&h.secondary.type!=="smoke"),obstacles:activeObstacleCount(),position:origin>=0,alternatives:roadOptions.length>1||roadOptions.length>0&&!!railAlternative}), sharedDependencies:()=>routeDependencyInfo({verify:true}), resilience: assistantResilience, transport: transportInformation, scenario: agentScenario, whatIf: agentWhatIf, evidence: graphEvidence, dependency: dependencyEvidence, restore: compareRestorations, rankCritical:rankCriticalRoads, exitAccess:exitAccessByArea, floodPhases:()=>currentFloodComparison()??{error:"No secondary flood damage is active."}, preview:previewAssistantAction, openEvidence:openAssistantEvidence, mapSnapshot:assistantMapSnapshot, defaultDependency, revision: () => scenarioRevision, conversationScope: shareState, chatContext:()=>({territory:territory.label,dataset:territory.datasetVersion,scenario:curScn?.title??"Custom scenario"}), conversationChanged:()=>{if(initialSetup!==undefined)window.dispatchEvent(new Event("egress:state"));}, esc, context: () => ({ label: territory.label, region: territory.region, country: territory.country, datasetVersion: territory.datasetVersion, populationLabel: territory.populationLabel, populationYear: territory.populationReferenceYear, populationCoverage: territory.populationCoverage, capabilities: territory.capabilities, scenarioRevision }) });
  for (const selector of mapMenuSelectors) {
    $(selector).ontoggle = () => { if ($(selector).open) closeMapMenus(selector); };
  }
  for (const selector of ["#showBuildings", "#showServices", "#showCensus", "#showTransport"]) $(selector).onchange = draw;
  $("#alpha").oninput = (e) => setBasemapOpacity(e.target.value / 100);
  initBasemap($("#basemap"), $("#attr"));
  $("#zin").onclick = () => zoomBy(1.5); $("#zout").onclick = () => zoomBy(1 / 1.5); $("#zfit").onclick = returnToStudy;
  const m = location.hash.match(/^#s=(.+)$/);
  const defaultScenario = () => findScenario(territory.defaultScenarioId) ?? SCENARIOS[0];
  let restored=false;
  if(pendingSession?.setup){
    try{
      const saved=JSON.parse(decodeURIComponent(escape(atob(pendingSession.setup))));
      if(saved.t===territory.territoryId&&(saved.dv===territory.datasetVersion||pendingSession.dirty===true&&territory.compatibleRoadVersions?.includes(saved.dv)))restored=applyShared(pendingSession.setup,pendingSession.metadata)===true;
    }catch(error){console.warn("Session restore skipped",error);}
  }
  if(!restored){
    if (!m) loadScenario(findScenario(new URLSearchParams(location.search).get("scenario")) ?? defaultScenario());
    else {
      try { if (applyShared(m[1]) === false) return; }
      catch (e) {
        console.warn(e);
        loadScenario(defaultScenario());
        setMapHint("This scenario link could not be loaded.");
      }
    }
  }
  initialSetup = restored&&pendingSession.dirty&&typeof pendingSession.baseline==="string"?pendingSession.baseline:shareState();
  pendingSession=null;
}

window.addEventListener("resize", resize);
// The stage can change height without a window resize (header, banners). Keep the canvas buffer equal to its displayed size,
// otherwise the drawing is stretched and no longer lines up with the basemap underneath.
// Deferred to the next frame: resizing inside the observer callback makes WebKit report a "ResizeObserver loop" error.
if (typeof ResizeObserver === "function") {
  new ResizeObserver(() => requestAnimationFrame(() => { if (cv.clientWidth !== W || cv.clientHeight !== H) resize(); })).observe(cv);
  let graphW=0,graphH=0,graphFrame=0;
  new ResizeObserver(()=>{
    if(graphFrame)return;graphFrame=requestAnimationFrame(()=>{
      graphFrame=0;const w=roadGraph.clientWidth,h=roadGraph.clientHeight;
      if(!w||!h||w===graphW&&h===graphH)return;
      graphW=w;graphH=h;
      if(workspace?.active()&&centralView()==="graph"&&graphRenderer){
        try{graphRenderer.resize?.();graphRenderer.refresh();}catch{useGraphFallback(graphFallbackModel);}
      }
    });
  }).observe(roadGraph);
}
export async function start(saved=null) {
  pendingSession=saved;
  resize();
  await boot();
  if (initialSetup === undefined) return null;
  if(saved?.setup===shareState()){window.__agent?.restoreConversation(saved.conversations);restoreMapSession(saved.mapSession);}
  initWorkspace();
  if(!saved&&!location.hash&&curScn?.viewRadius){resize();framePreset(curScn);draw();}
  return {
    territory: territory.territoryId,
    scenario: () => curScn?.id,
    snapshot: shareState,
    conversation:()=>window.__agent?.snapshotConversation()??{},
    mapSession: snapshotMapSession,
    central:centralView,
    isDesktop:()=>workspace?.enabled()??false,
    sessionMetadata: () => ({hazSeq,hazards:hazards.map(({label,scenario_id})=>({label,scenario_id}))}),
    baseline: () => initialSetup,
    show: showView,
    dirty: () => initialSetup !== shareState(),
    load: (id) => {
      setEditing(false);
      loadScenario(findScenario(id));
      window.__agent?.restoreConversation(null);
      initialSetup = shareState();
    },
  };
}
window.__egress = { openDetails:(kind,id)=>{showView("graph");selectGraphEntity(entity(kind,id));renderDependencies();showGraphDetails();}, hazardList:()=>hazards.map(h=>({id:h.id,label:h.label})), routeRenderInfo:()=>{const d=routeDisplayGeometry();return {strokes:d.roadStrokes.map(r=>({ids:r.ids,keys:r.keys,points:r.points,style:roadStrokeStyle(r.ids,selectedRouteOption)})),roads:d.options.flatMap(o=>o.runs.filter(r=>r.mode==="road").map(r=>({id:o.id,keys:r.segments.map(s=>s.key),points:r.points}))) };}, arcEnds: (k) => [eu[k], ev[k]], routeDependencyInfo, removeHazard, savedAnalyses, compareSavedAnalyses, assistantResilience, exportResilience, analysisPreviewState: () => restorationPreview ? {interaction:!!restorationPreview.interaction, mixed:[...(restorationPreview.mixed ?? [])], physicalOpen:[...(restorationPreview.physicalOpen ?? [])], memberNodes:restorationPreview.memberNodes ?? [], memberZones:(restorationPreview.memberZones ?? []).map(z=>z.id), affectedJunctions:restorationPreview.affectedJunctions ?? [], hasPath:!!restorationPreview.path, sites:[...(restorationPreview.sites ?? [])]} : null, basemapScreen, q, transportInformation, routeAssessment, transportState: () => transportEval, railAlternative:()=>railAlternative, roadOptions:()=>roadOptions, setSmoke, addFloodDamage, secondaryInformation, compareFloodPhases, applyShared, mapViewInfo:()=>({...view}), exitAccessByArea, selectedRouteOption:()=>selectedRouteOption, scenarioInformation, relationInformation, graphViewInfo:()=>({revision:graphRevision,nodes:graphRenderer?.getGraph().order,edges:graphRenderer?.getGraph().size,retained_road_junctions:graphProjection?.keep.reduce((a,b)=>a+b,0),represented_segments:graphProjection?.originalEdges,camera_ratio:graphRenderer?.getCamera().getState().ratio,min_camera_ratio:graphRenderer?.getSetting("minCameraRatio")}), graphScreenOf:(kind,id)=>{const p=graphRenderer?.getNodeDisplayData(visualSelectionKey({kind,id}));return p?graphRenderer.framedGraphToViewport(p):null;}, outlineScreen: (id, seg) => { const P = curveXY(hazards.find((h) => h.id === id).curve).P.filter((q2) => q2[2] === seg); return toScreen(P[Math.floor(P.length / 2)]); }, screenOf: (lat, lon) => toScreen(toXY(lat, lon)), get state() { return { origin, dest, route, ranked, hazards }; }, setOrigin: (i) => { origin = i; update(); }, setDest: (i) => { dest = i; update(); }, addHazard, critical, clearHazards, nearestTo, update, loadScenario, findScenario, agentWhatIf, dependencyEvidence, compareRestorations, counterfactual, runResilience, resilienceEvidence, previewResilience, clearAnalysisPreview, resilienceScopeNow, lastResilience, publicRun, resilienceState: () => resilience, ledger, RI, compareScenarios, evaluateScenario, effectsOf, variantSets, shareState, get scenarios() { return SCENARIOS; }, get territory() { return territory; }, get N() { return N; }, get closedEdges() { return closed; }, get blkArray() { return blk; } };

// Every overlay inside the map belongs to its pinch surface. Capture at document
// level so controls, nested SVGs, labels and moving fingers cannot swallow it.
const stage=$("#stage");
mapPinch=installMapPinch({
  stage,gestureTarget:document,touchTarget:document,canvas:cv,
  isSurface:target=>target===stage||!!(target&&stage.contains?.(target)),
  ready:()=>!!studyBounds&&W>0&&H>0&&centralView()==="map"&&!document.body?.dataset.library,
  getView:()=>view,clampScale:zoomScale,
  applyView:next=>{view=next;keepStudyInView();redraw();},
  cancelPointers:resetMapPointers
});
