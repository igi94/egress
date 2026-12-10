// Shared Node harness: the real web/app.js and the real bundled Relate WASM with a minimal DOM stub.
// `overrides` replaces territory package files (path relative to web/, e.g. data/territories/<id>/roads.json).
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const noop = () => {};
export const elements = new Map();
const context = new Proxy({}, { get: (_, key) => key === "createRadialGradient" ? () => ({ addColorStop: noop }) : noop });
function element() {
  return { style: {}, dataset: {}, children: [], clientWidth: 0, clientHeight: 0, textContent: "", innerHTML: "", hidden: false,
    classList: { toggle: noop, remove: noop, add: noop }, focus: noop, append: noop, setAttribute: noop, removeAttribute: noop, addEventListener: noop, querySelectorAll: () => [], querySelector: element,
    getContext: () => context, replaceChildren(...c) { this.children = c; }, disabled: false, value: "", open: false, showModal: noop, close: noop };
}
export let overrides = {};
export function installDom(territory) {
  globalThis.document = { addEventListener: noop, title: "", querySelector(s) { if (!elements.has(s)) elements.set(s, element()); return elements.get(s); }, querySelectorAll: () => [], createElement: element };
  globalThis.window = globalThis; globalThis.devicePixelRatio = 1; globalThis.matchMedia = () => ({ matches: false });
  globalThis.location = { hash: "", search: `?t=${territory}`, pathname: "/" };
  globalThis.sessionStorage = { removeItem: noop }; globalThis.addEventListener = noop; globalThis.dispatchEvent = noop;
  globalThis.requestAnimationFrame = (fn) => { queueMicrotask(fn); return 1; };
  globalThis.fetch = async (input) => {
    const name = input instanceof URL ? input.pathname : "web/" + String(input).slice(2);
    const rel = name.slice(4);
    if (Object.hasOwn(overrides, rel)) return Response.json(overrides[rel]);
    try { return new Response(await readFile(name), { headers: { "Content-Type": name.endsWith(".wasm") ? "application/wasm" : "application/json" } }); }
    catch { return new Response("not found", { status: 404 }); }
  };
}
export function setOverrides(o) { overrides = o; }
export async function bootApp(territory, files = {}) {
  installDom(territory); overrides = files;
  const app = await import(pathToFileURL(process.cwd() + "/web/app.js"));
  await app.start();
  return globalThis.__egress;
}
export const readTerritory = async (territory, f) => JSON.parse(await readFile(`web/data/territories/${territory}/${f}`));
// Convert an abstract oracle fixture to a territory package (override files).
export function fixturePackage(fx, territory, manifest, version) {
  const nodes = Array.from({ length: fx.n }, (_, i) => [100 + i, 39 + i * .003, 9]);
  const edges = fx.edges.map(([u, v]) => [u, v, 300, 10, 0, 0]);
  const access = (i) => ({ i, metres: 0, method: "fixture", confidence: "mapped" });
  const assets = fx.assets.map((a) => ({ id: a.id, kind: a.kind, name: a.id, building: !!a.building, roles: a.roles, lat: nodes[a.access[0] ?? 0][1], lon: 9, zone: null, sourceId: "fixture", access: a.access.map(access) }));
  const zones = (fx.zones ?? []).map((z) => ({ id: z.id, population: z.population, referenceYear: 2021, sourceId: "fixture", polygons: [], junctions: z.junctions }));
  const m = { ...manifest, datasetVersion: version, center: [39, 9], projectionOrigin: [39, 9], roadBounds: [38.99, 8.99, 39.1, 9.01], analysisBounds: [38.99, 8.99, 39.1, 9.01], defaultScenarioId: "blank" };
  const T = `data/territories/${territory}/`;
  return { [T + "manifest.json"]: m,
    [T + manifest.files.roads]: { nodes, edges, edgeWayIds: edges.map((_, k) => 11 + k), highways: ["residential"], names: [""], exits: fx.exits.map((i) => [i, "N", "Fixture exit " + i]) },
    [T + manifest.files.assets]: { assets }, [T + manifest.files.population]: zones, [T + manifest.files.scenarios]: [{ id: "blank", title: "Blank", type: "blank", hazards: [] }],
    [T + manifest.files.sources]: [{ id: "fixture", title: "Synthetic fixture", publisher: "Egress", url: "", license: "", referencePeriod: "2021" }],
    [T + manifest.files.context]: { metrics: [], layers: [], notAcquired: [] }, [T + manifest.files.transport]: { nodes: [], rail: { nodes: [], edges: [], boundary: [] }, lines: [] } };
}
