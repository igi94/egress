// Basemap check for REAL browsers that cannot be automated (Safari on macOS, Safari on an iPhone on the same network).
// It serves the app plus a check page; open the printed address in the browser, keep the window in front, and the result
// appears on the page and in this terminal. Nothing is added to the shipped app. Usage: node tests/real_browser_check.mjs [port]
// Add --lan to listen on the local network (for a phone); by default only this computer can connect.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { extname, join, normalize } from "node:path";

const port = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 8765), lan = process.argv.includes("--lan");
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".webp": "image/webp", ".svg": "image/svg+xml", ".png": "image/png" };

const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Egress basemap check</title>
<body style="font:14px system-ui;margin:8px;background:#111;color:#eee"><pre id="out">Running…</pre>
<iframe id="app" style="width:100%;height:70vh;border:1px solid #444"></iframe><script type="module">
const out = document.querySelector("#out"), frame = document.querySelector("#app");
const territory = new URLSearchParams(location.search).get("t") || "monterosso";
const report = { userAgent: navigator.userAgent, territory, devicePixelRatio, webgl2: !!document.createElement("canvas").getContext("webgl2"), steps: [], errors: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (test, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = test(); if (v) return v; } catch {} await sleep(200); } throw new Error("timeout: " + what); };
// Progress lines make a stalled run (hidden window, locked screen, offline) diagnosable from the terminal.
const progress = (step) => fetch("/__check/progress", { method: "POST", body: step + " visibility=" + document.visibilityState + " webgl2=" + report.webgl2 + " | " + navigator.userAgent });
progress("page loaded");
try {
  frame.src = "/?t=" + territory;
  const w = () => frame.contentWindow, d = () => frame.contentDocument;
  await until(() => d().querySelector("#status")?.textContent === "Ready" && w().__egress, 120000, "app ready");
  progress("app ready, basemap=" + d().querySelector("#basemap").dataset.status);
  w().addEventListener("error", (e) => report.errors.push(e.message));
  report.status = await until(() => { const s = d().querySelector("#basemap").dataset.status; return s === "ready" || s === "unavailable" ? s : null; }, 60000, "basemap ready (is the window in front and online?)");
  report.attribution = d().querySelector("#attr").textContent;
  const measure = async (name) => {
    await sleep(700);
    const c = d().querySelector("#map").getBoundingClientRect(), [clat, clon] = w().__egress.territory.center;
    let max = 0, n = 0;
    for (const dlat of [-0.02, -0.01, 0, 0.01, 0.02]) for (const dlon of [-0.03, 0, 0.03]) {
      const a = w().__egress.screenOf(clat + dlat, clon + dlon), b = w().__egress.basemapScreen(clat + dlat, clon + dlon);
      if (!b || a[0] < 0 || a[1] < 0 || a[0] > c.width || a[1] > c.height) continue;
      max = Math.max(max, Math.hypot(a[0] - b[0], a[1] - b[1])); n++;
    }
    const cv = d().querySelector("#map"), m = d().querySelector("#basemap canvas");
    // The simulation canvas must not be stretched: drawing buffer size = displayed size.
    const stretchPx = Math.max(Math.abs(cv.width / w().devicePixelRatio - cv.clientWidth), Math.abs(cv.height / w().devicePixelRatio - cv.clientHeight));
    report.steps.push({ name, points: n, maxErrorPx: Math.round(max * 100) / 100, stretchPx: Math.round(stretchPx * 10) / 10, canvas: [Math.round(c.width), Math.round(c.height)], mapCanvas: m ? [m.width, m.height] : null });
  };
  if (report.status === "ready") {
    await measure("initial view");
    d().querySelector("#zin").click(); await measure("zoom in");
    d().querySelector("#zin").click(); await measure("zoom in again");
    const r = d().querySelector("#map").getBoundingClientRect();
    d().querySelector("#map").dispatchEvent(new (w().WheelEvent)("wheel", { clientX: r.left + r.width * 0.8, clientY: r.top + r.height * 0.25, deltaY: -240, bubbles: true, cancelable: true }));
    await measure("off-centre wheel zoom (moves the centre)");
    d().querySelector("#zout").click(); await measure("zoom out");
    frame.style.height = "55vh"; frame.style.width = "92%"; await measure("window resized");
    d().querySelector("#zfit").click(); await measure("back to study area");
  }
  report.passed = report.status === "ready" && report.steps.every((s) => s.points > 0 && s.maxErrorPx <= 1.5 && s.stretchPx <= 1) && !report.errors.length;
} catch (error) { report.errors.push(String(error.message || error)); report.passed = false; }
out.textContent = (report.passed ? "PASSED" : "NOT PASSED") + "\\n" + JSON.stringify(report, null, 1);
fetch("/__check/result", { method: "POST", body: JSON.stringify(report) });
</script>`;

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "POST" && url.pathname === "/__check/progress") {
    let body = ""; for await (const chunk of req) body += chunk;
    console.log("PROGRESS " + body.slice(0, 600)); res.end("ok"); return;
  }
  if (req.method === "POST" && url.pathname === "/__check/result") {
    let body = ""; for await (const chunk of req) body += chunk;
    console.log("RESULT " + body); res.end("ok"); return;
  }
  if (url.pathname === "/__check/") { res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }); res.end(page); return; }
  const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  try {
    const file = join("web", path.endsWith("/") ? path + "index.html" : path);
    const body = await readFile(file);
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }); res.end(body);
  } catch { res.writeHead(404); res.end("not found"); }
}).listen(port, lan ? "0.0.0.0" : "127.0.0.1", () => {
  console.log(`Open http://localhost:${port}/__check/ in the browser to check.`);
  if (lan) for (const list of Object.values(networkInterfaces())) for (const i of list ?? []) if (i.family === "IPv4" && !i.internal) console.log(`From a phone on the same network: http://${i.address}:${port}/__check/`);
});
