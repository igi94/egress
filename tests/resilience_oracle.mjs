// Independent oracle for the resilience analyses. It shares NO code with web/resilience.js or web/app.js:
// directed reachability is Floyd-Warshall on a boolean matrix, every action subset is enumerated exhaustively and
// the expected recovery / interaction sets are derived from their mathematical definitions with plain arrays.
// Fixture format (abstract small graphs; the WASM test converts the same fixtures to a territory package):
//   { n, edges:[[u,v]...], exits:[node...], actions:[{id, edges:[k...], nodes:[i...]}],
//     assets:[{id, kind, building, roles?, access:[node...]}], zones:[{id, population, junctions:[node...]}] }

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const HEALTH = ["hospital", "clinic", "pharmacy"], FOOD = ["supermarket"], FUEL = ["fuel"];
const roleSet = (a) => [a.kind, ...(a.roles ?? [])];
const isService = (a) => (a.kind !== "building" && a.kind !== "bridge") || (a.roles ?? []).some((r) => r !== "building" && r !== "bridge");

function closure(fx, blockedNodes, closedEdges) {
  const n = fx.n, R = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => i === j && !blockedNodes.has(i)));
  fx.edges.forEach(([u, v], k) => { if (!closedEdges.has(k) && !blockedNodes.has(u) && !blockedNodes.has(v)) R[u][v] = true; });
  for (let m = 0; m < n; m++) for (let i = 0; i < n; i++) if (R[i][m]) for (let j = 0; j < n; j++) if (R[m][j]) R[i][j] = true;
  return R;
}
const sorted = (xs) => [...xs].sort((a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));

// Loss sets (sorted arrays; null = layer not evaluable) when exactly `active` actions are in force.
export function oracleLoss(fx, active) {
  const blockedNodes = new Set(), closedEdges = new Set();
  for (const a of fx.actions) if (active.includes(a.id)) { a.nodes.forEach((i) => blockedNodes.add(i)); a.edges.forEach((k) => closedEdges.add(k)); }
  const base = closure(fx, new Set(), new Set()), now = closure(fx, blockedNodes, closedEdges);
  const toExit = (R, u) => fx.exits.some((e) => R[u][e]);
  const lostNodes = []; for (let u = 0; u < fx.n; u++) if (toExit(base, u) && !toExit(now, u)) lostNodes.push(u);
  const lostAsset = (reachFn) => fx.assets.filter((a) => a.access.some((u) => reachFn(base, u)) && !a.access.some((u) => reachFn(now, u))).map((a) => a.id);
  const exitLost = lostAsset(toExit);
  const out = { nodes: sorted(lostNodes) };
  out.buildings = sorted(exitLost.filter((id) => fx.assets.find((a) => a.id === id).building));
  out.services = sorted(exitLost.filter((id) => isService(fx.assets.find((a) => a.id === id))));
  const sources = fx.assets.filter((a) => roleSet(a).includes("responder")).flatMap((a) => a.access);
  out.responders = sources.length ? sorted(lostAsset((R, u) => sources.some((s) => R[s][u]))) : null;
  for (const [key, kinds] of [["healthcare", HEALTH], ["food", FOOD], ["fuel", FUEL]]) {
    const targets = fx.assets.filter((a) => roleSet(a).some((r) => kinds.includes(r))).flatMap((a) => a.access);
    out[key] = targets.length ? sorted(lostAsset((R, u) => targets.some((t) => R[u][t]))) : null;
  }
  out.zones = fx.zones?.length ? sorted(fx.zones.filter((z) => z.junctions.some((j) => lostNodes.includes(j))).map((z) => z.id)) : null;
  return out;
}
export const METRICS = ["nodes", "buildings", "services", "responders", "healthcare", "food", "fuel", "zones"];
const minus = (a, b) => a.filter((x) => !b.includes(x));
const inter = (a, b) => a.filter((x) => b.includes(x));
const uni = (a, b) => [...new Set([...a, ...b])];
const key = (xs) => JSON.stringify(sorted(xs));

// Exhaustive expected results from first principles. Returns maps keyed by sorted action ids.
export function oracleAnalysis(fx) {
  const ids = fx.actions.map((a) => a.id), full = oracleLoss(fx, ids);
  const loss = (removed) => oracleLoss(fx, ids.filter((id) => !removed.includes(id)));
  const rest = {}, inter2 = {};
  const subsets = [[]]; for (const id of ids) subsets.push(...subsets.map((s) => [...s, id]));
  const pairs = subsets.filter((s) => s.length === 2).map(sorted);
  for (const id of ids) {
    const L = loss([id]); rest[key([id])] = {};
    for (const m of METRICS) rest[key([id])][m] = full[m] === null ? null : { recovered: minus(full[m], L[m]), remaining: L[m].length, regress: minus(L[m], full[m]) };
  }
  for (const [a, b] of pairs) {
    const L = loss([a, b]); rest[key([a, b])] = {}; inter2[key([a, b])] = {};
    const LA = loss([b]) /* K + A */, LB = loss([a]) /* K + B */;
    for (const m of METRICS) {
      if (full[m] === null) { rest[key([a, b])][m] = null; inter2[key([a, b])][m] = null; continue; }
      const gA = rest[key([a])][m].recovered, gB = rest[key([b])][m].recovered, gAB = minus(full[m], L[m]);
      const U = uni(gA, gB);
      rest[key([a, b])][m] = { recovered: gAB, remaining: L[m].length, joint: minus(gAB, U), overlap: inter(gA, gB), unionSubset: U.every((x) => gAB.includes(x)), regress: minus(L[m], full[m]) };
      const DA = minus(LA[m], L[m]), DB = minus(LB[m], L[m]), DAB = minus(full[m], L[m]);
      inter2[key([a, b])][m] = { background: L[m].length, a: DA.length, b: DB.length, both: DAB.length, combined: minus(DAB, uni(DA, DB)), overlap: inter(DA, DB), subsetOk: uni(DA, DB).every((x) => DAB.includes(x)) };
    }
  }
  return { full, rest, inter: inter2, ids, pairs };
}

/* ---------- fixtures ---------- */
const building = (id, access, extra = {}) => ({ id, kind: "building", building: true, access, ...extra });
export const fixtures = {
  // T01 parallel routes: H->A->X and H->B->X. P blocks A->X, Q blocks B->X.
  T01: () => ({ n: 4, exits: [0], edges: [[3, 1], [1, 0], [3, 2], [2, 0]],
    actions: [{ id: "P", edges: [1], nodes: [] }, { id: "Q", edges: [3], nodes: [] }], assets: [building("h", [3])], zones: [] }),
  // T02 series: H->A->X. P blocks H->A, Q blocks A->X.
  T02: () => ({ n: 3, exits: [0], edges: [[2, 1], [1, 0]],
    actions: [{ id: "P", edges: [0], nodes: [] }, { id: "Q", edges: [1], nodes: [] }], assets: [building("h", [2])], zones: [] }),
  // T03 duplicate blocker of the same directed segment H->X.
  T03: () => ({ n: 2, exits: [0], edges: [[1, 0]],
    actions: [{ id: "P", edges: [0], nodes: [] }, { id: "Q", edges: [0], nodes: [] }], assets: [building("h", [1])], zones: [] }),
  // T04 direction: H->X open, X->H blocked. Responder at X cannot reach h; exit access of h preserved.
  T04: () => ({ n: 2, exits: [0], edges: [[1, 0], [0, 1]],
    actions: [{ id: "P", edges: [1], nodes: [] }, { id: "Q", edges: [], nodes: [] }],
    assets: [building("h", [1]), { id: "R", kind: "responder", building: false, access: [0] }], zones: [] }),
  // T05 multi-access, unmapped and baseline-unreachable assets.
  T05: () => ({ n: 3, exits: [0], edges: [[1, 0]],
    actions: [{ id: "P", edges: [0], nodes: [] }, { id: "Z", edges: [], nodes: [] }],
    assets: [building("multi", [1, 0]), building("single", [1]), building("unmapped", []), building("unreachable", [2])], zones: [] }),
  // T07 fuel absent (null), healthcare present with measured zero impact, building+service overlap.
  T07: () => ({ n: 4, exits: [0], edges: [[3, 1], [1, 0], [3, 2], [2, 0]],
    actions: [{ id: "P", edges: [1], nodes: [] }, { id: "Q", edges: [3], nodes: [] }],
    assets: [building("h", [3]), { id: "clinic", kind: "clinic", building: true, access: [0] }, { id: "svc", kind: "shop", building: true, access: [3] }], zones: [] }),
  // T08 background Z already cuts h; P and Q add nothing for h.
  T08: () => ({ n: 4, exits: [0], edges: [[3, 2], [2, 0], [2, 1], [1, 0]],
    actions: [{ id: "Z", edges: [0], nodes: [] }, { id: "P", edges: [1], nodes: [] }, { id: "Q", edges: [2], nodes: [] }], assets: [building("h", [3])], zones: [] }),
  // T08b third blocker Z shares segment A->X with Q: pair (P,Q) leaves it closed.
  T08b: () => ({ n: 3, exits: [0], edges: [[2, 1], [1, 0]],
    actions: [{ id: "P", edges: [0], nodes: [] }, { id: "Q", edges: [1], nodes: [] }, { id: "Z", edges: [1], nodes: [] }], assets: [building("h", [2])], zones: [] }),
  // T09 zone with two junctions B and C regained only after both blockers are lifted. population is context only.
  T09: () => ({ n: 4, exits: [0], edges: [[3, 2], [2, 1], [1, 0]],
    actions: [{ id: "P", edges: [0], nodes: [] }, { id: "Q", edges: [1], nodes: [] }], assets: [], zones: [{ id: "Z", population: 700, junctions: [2, 3] }] }),
};
export function bigAssets(count) { // T06
  const fx = fixtures.T01();
  fx.assets = Array.from({ length: count }, (_, i) => building("b" + String(i).padStart(3, "0"), [3]));
  return fx;
}
// T10: leaf fixture with `positive` recovering actions and `dummy` zero-recovery actions (they close edges nothing depends on).
export function wideFixture(positive, dummy) {
  const n = 1 + positive + dummy * 2, edges = [], actions = [], assets = [];
  for (let i = 0; i < positive; i++) { edges.push([1 + i, 0]); actions.push({ id: "A" + String(i).padStart(2, "0"), edges: [i], nodes: [] }); assets.push(building("s" + i, [1 + i])); }
  for (let d = 0; d < dummy; d++) { const u = 1 + positive + 2 * d, v = u + 1; edges.push([u, v]); actions.push({ id: "D" + String(d).padStart(2, "0"), edges: [edges.length - 1], nodes: [] }); }
  return { n, exits: [0], edges, actions, assets, zones: [] };
}
// T16 random small directed graphs, fixed seed.
export function randomFixture(seed) {
  const rnd = mulberry32(seed), int = (a, b) => a + Math.floor(rnd() * (b - a + 1)), pick = (xs) => xs[int(0, xs.length - 1)];
  const n = int(4, 9), edges = [];
  for (let k = int(n, 2 * n + 2); k > 0; k--) { const u = int(0, n - 1); let v = int(0, n - 1); if (v === u) v = (v + 1) % n; edges.push([u, v]); }
  const exits = [...new Set([int(0, n - 1), rnd() < .4 ? int(0, n - 1) : 0])];
  const actions = Array.from({ length: int(2, 4) }, (_, i) => rnd() < .25 ? { id: "A" + i, edges: [], nodes: [int(0, n - 1)] } : { id: "A" + i, edges: [...new Set(Array.from({ length: int(1, 3) }, () => int(0, edges.length - 1)))], nodes: [] });
  const kinds = ["building", "building", "building", "clinic", "responder", "supermarket", "fuel", "shop"];
  const assets = Array.from({ length: int(3, 7) }, (_, i) => { const kind = pick(kinds); return { id: "a" + i, kind, building: kind === "building" || rnd() < .5, access: [...new Set(Array.from({ length: int(0, 3) }, () => int(0, n - 1)))] }; });
  const zones = rnd() < .8 ? Array.from({ length: int(1, 2) }, (_, i) => ({ id: "z" + i, population: int(10, 900), junctions: [...new Set(Array.from({ length: int(1, 3) }, () => int(0, n - 1)))] })) : [];
  return { n, exits, edges, actions, assets, zones };
}

// Engine adapter (production interface) backed by the oracle reachability: used to test algebra and the ledger in isolation.
export function oracleEngine(fx, { onEvaluate, alive = () => true, nodeId = (i) => i } = {}) {
  const ids = fx.actions.map((a) => a.id);
  return {
    actions: fx.actions.map((a) => ({ id: a.id, label: "Action " + a.id, kind: "road", size: a.edges.length + a.nodes.length })),
    evaluate(removed) {
      onEvaluate?.(removed);
      const L = oracleLoss(fx, ids.filter((id) => !removed.includes(id))), sets = {}, reasons = {};
      for (const m of METRICS) { sets[m] = L[m] === null ? null : new Set(m === "nodes" ? L[m].map(nodeId) : L[m]); reasons[m] = L[m] === null ? "layer not available" : null; }
      return { sets, reasons, ms: 0 };
    },
    isCurrent: alive, yieldToHost: async () => {},
  };
}
