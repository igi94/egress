// Static server for the browser tests. The OS picks a free port (no collisions between runs or with other programs) and the
// promise resolves only when the server is listening (no fixed sleep that a loaded machine can outlast).
// Node's own HTTP server replaces `python3 -m http.server` here: under the parallel requests of a test browser the Python
// server occasionally refused connections ("Failed to fetch dynamically imported module"), which made browser suites fail at
// random. Serving web/ with Python, as the README says, is unchanged for users; this only concerns the tests.
import http from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8" };

export async function startServer(dir = "web") {
  const root = path.resolve(dir);
  const srv = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      let file = path.join(root, decodeURIComponent(url.pathname));
      if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
      let info = await stat(file).catch(() => null);
      if (info?.isDirectory()) { file = path.join(file, "index.html"); info = await stat(file).catch(() => null); }
      if (!info?.isFile()) { res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found"); return; }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "Content-Length": info.size });
      if (req.method === "HEAD") { res.end(); return; }
      createReadStream(file).pipe(res);
    } catch { if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("static server did not start within 30 s")), 30000);
    srv.once("error", (e) => { clearTimeout(timer); reject(e); });
    srv.listen(0, () => { clearTimeout(timer); resolve(srv.address().port); });
  });
  const server = { kill() { srv.closeAllConnections?.(); srv.close(); } };
  return { server, port, base: `http://localhost:${port}/` };
}
