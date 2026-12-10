// Which graph operations does the vendored Relate WASM support natively? Prints a capability table and fails only if a
// capability the architecture relies on stops working. Usage (repo root): node tests/relate_capabilities.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import init, { RelateDb } from "../web/vendor/relate/relate.js";
await init({ module_or_path: await readFile("web/vendor/relate/relate_bg.wasm") });
const db = new RelateDb();
const run = (query, params) => JSON.parse(db.execute(query, params ? JSON.stringify(params) : null));
// Tiny graph: exits E; a->b->c->E, a->d->E (d is a detour); zone Z contains b and d; assets A1 at b, A2 at d, H hazard blocks edge b->c
run("UNWIND [0,1,2,3,4] AS i CREATE (:J {i:i})");
for (const [u, v, k] of [[0, 1, 0], [1, 2, 1], [2, 4, 2], [0, 3, 3], [3, 4, 4]]) run("MATCH (a:J {i:$u}), (b:J {i:$v}) CREATE (a)-[:ROAD {k:$k, blocked:false, time:1.0}]->(b)", { u, v, k });
run("CREATE (:Z {id:'z1', population:10})"); run("CREATE (:Z {id:'z2', population:5})");
run("MATCH (z:Z {id:'z1'}), (j:J) WHERE j.i IN [1,3] CREATE (z)-[:CONTAINS]->(j)");
run("MATCH (z:Z {id:'z2'}), (j:J {i:2}) CREATE (z)-[:CONTAINS]->(j)");
run("CREATE (:A {id:'a1'}), (:A {id:'a2'})");
run("MATCH (a:A {id:'a1'}), (j:J {i:1}) CREATE (a)-[:ACCESSES]->(j)"); run("MATCH (a:A {id:'a2'}), (j:J {i:3}) CREATE (a)-[:ACCESSES]->(j)");
run("CREATE (:H {id:'h1'}), (:S {k:1})"); run("MATCH (h:H), (s:S) CREATE (h)-[:BLOCKS]->(s)");
const tests = {
  "multi-hop join + aggregate (asset -> junction <- zone)": () => run("MATCH (a:A)-[:ACCESSES]->(j:J)<-[:CONTAINS]-(z:Z) RETURN z.id AS zone, count(DISTINCT a) AS assets ORDER BY zone").rows,
  "COUNT DISTINCT / SUM over joined rows": () => run("MATCH (z:Z)-[:CONTAINS]->(j:J) WITH DISTINCT z RETURN sum(z.population) AS pop").rows,
  "variable-length path": () => run("MATCH (a:J {i:0})-[:ROAD*1..3]->(b:J {i:4}) RETURN count(*) AS paths").rows,
  "variable-length path avoiding blocked edges": () => run("MATCH (a:J {i:0})-[r:ROAD*1..3]->(b:J {i:4}) WHERE all(x IN r WHERE x.k <> 1) RETURN count(*) AS paths").rows,
  "shortestPath (unweighted)": () => run("MATCH p = shortestPath((a:J {i:0})-[:ROAD*]->(b:J {i:4})) RETURN length(p) AS hops").rows,
  "OPTIONAL MATCH": () => run("MATCH (a:A) OPTIONAL MATCH (a)-[:ACCESSES]->(j:J) RETURN a.id AS a, j.i AS j ORDER BY a").rows,
  "NOT EXISTS / pattern predicate": () => run("MATCH (j:J) WHERE NOT (j)<-[:ACCESSES]-(:A) RETURN count(j) AS n").rows,
  "COLLECT + list functions": () => run("MATCH (z:Z)-[:CONTAINS]->(j:J) RETURN z.id AS z, collect(j.i) AS js ORDER BY z").rows,
  "set a property on a relationship": () => { run("MATCH ()-[r:ROAD {k:1}]->() SET r.blocked = true"); return run("MATCH ()-[r:ROAD]->() WHERE r.blocked = true RETURN r.k AS k").rows; },
  "hazard -> closure segment -> junction relationship traversal": () => run("MATCH (h:H)-[:BLOCKS]->(s:S) RETURN h.id AS h, s.k AS k").rows,
  "CASE expression": () => run("MATCH (z:Z) RETURN z.id AS z, CASE WHEN z.population > 7 THEN 'big' ELSE 'small' END AS size ORDER BY z").rows,
  "MERGE": () => run("MERGE (:M {id:'m'}) MERGE (:M {id:'m'}) WITH 1 AS x MATCH (m:M) RETURN count(m) AS n").rows,
  "DETACH DELETE": () => { run("MATCH (s:S) DETACH DELETE s"); return run("MATCH (s:S) RETURN count(s) AS n").rows; },
};
const table = [];
for (const [name, fn] of Object.entries(tests)) {
  try { const out = fn(); table.push([out?.error ? "NO " : "yes", name, JSON.stringify(out).slice(0, 110)]); }
  catch (e) { table.push(["NO ", name, String(e.message).slice(0, 110)]); }
}
for (const r of table) console.log(r.join(" | "));
// What the architecture relies on (must stay supported):
const ok = (n) => table.find((r) => r[1].startsWith(n))[0] === "yes";
for (const must of ["multi-hop join", "COUNT DISTINCT", "OPTIONAL MATCH", "COLLECT", "set a property", "hazard -> closure", "DETACH DELETE"]) assert.ok(ok(must), must + " is required");
console.log("Relate capability probe finished");
