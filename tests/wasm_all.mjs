// Runs tests/wasm.mjs once per territory in the catalog (separate processes: one territory per page load).
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const catalog = JSON.parse(readFileSync("web/data/catalog.json"));
let failed = 0;
for (const t of catalog.territories) {
  const r = spawnSync("node", ["tests/wasm.mjs"], { env: { ...process.env, TERRITORY: t.id }, stdio: "inherit" });
  if (r.status !== 0) { failed++; console.error(`FAILED: ${t.id}`); }
}
process.exit(failed ? 1 : 0);
