// Basemap of the main map: OpenFreeMap vector tiles, native "Dark" style, drawn by MapLibre GL JS underneath the simulation canvas.
// The basemap is optional decoration: routing and every analysis use only the territory graph. Without WebGL 2, or if the
// map cannot be loaded, nothing else is drawn in its place and the infrastructure network stays on the existing dark background.
// One projection per territory for the simulation: planar metres around the territory's projection origin latitude.
let C0 = Math.cos((39.765 * Math.PI) / 180);
export function setProjection(lat0) { C0 = Math.cos((lat0 * Math.PI) / 180); }
export const toXY = (lat, lon) => [lon * 111320 * C0, -lat * 110540];
export const fromXY = (x, y) => [-y / 110540, x / (111320 * C0)];

export const STYLE_URL = "https://tiles.openfreemap.org/styles/dark";
export const WATER_COLOR = "#173b56", WATERWAY_COLOR = "#285b79";
// Semantic style layers, not a CSS filter or replacement tile service.
export function waterPaintOverrides(layers){
  return (layers??[]).flatMap(l=>{
    const source=l["source-layer"];
    if(source==="water"&&l.type==="fill")return [{id:l.id,property:"fill-color",value:WATER_COLOR}];
    if((source==="waterway"||source==="water")&&l.type==="line")return [{id:l.id,property:"line-color",value:WATERWAY_COLOR}];
    return [];
  });
}
const link = (href, text) => '<a href="' + href + '" target="_blank" rel="noopener">' + text + "</a>";
const MAP_CREDIT = link("https://openfreemap.org", "OpenFreeMap") + " " + link("https://openmaptiles.org", "© OpenMapTiles") + " Data from " + link("https://www.openstreetmap.org/copyright", "OpenStreetMap");
const DATA_CREDIT = "Road data " + link("https://www.openstreetmap.org/copyright", "© OpenStreetMap contributors");
// Extra height of the map element so that the small vertical scaling below never leaves an uncovered strip.
const SLACK = 1.04;

export const state = { status: "off" }; // off | loading | ready | unavailable
let host = null, credit = null, map = null, pending = null, lastSize = "", lastCamera = "";

/* MapLibre uses Web Mercator, the simulation uses planar metres. East-west they agree exactly once the zoom matches.
   North-south they differ by a factor that is constant to first order, so the map element is scaled vertically by it
   around the screen centre. What remains is second order in the latitude distance from the centre. */
export function cameraFor(W, H, view) {
  const [lat, lon] = fromXY((W / 2 - view.ox) / view.s, (H / 2 - view.oy) / view.s);
  const pxPerDegreeLon = view.s * 111320 * C0;
  return { center: [lon, lat], zoom: Math.log2((pxPerDegreeLon * 360) / 512), scaleY: (110540 * Math.cos((lat * Math.PI) / 180)) / (111320 * C0) };
}

function setStatus(status) {
  state.status = status;
  if (!host) return;
  host.dataset.status = status;
  host.hidden = status === "unavailable";
  if (credit) { credit.innerHTML = status === "ready" ? MAP_CREDIT : DATA_CREDIT; credit.hidden = false; }
}

const hasWebGL2 = () => {
  try { return typeof WebGL2RenderingContext !== "undefined" && !!document.createElement("canvas").getContext("webgl2"); }
  catch { return false; }
};

export async function initBasemap(element, creditElement) {
  host = element; credit = creditElement;
  if (!host || !hasWebGL2()) return setStatus("unavailable");
  setStatus("loading");
  try {
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet"; sheet.href = new URL("./vendor/maplibre/maplibre-gl.css", import.meta.url).href;
    document.head.appendChild(sheet);
    const maplibre = await import("./vendor/maplibre/maplibre-gl.mjs");
    const camera = pending ? cameraFor(...pending) : { center: [0, 0], zoom: 1 };
    map = new maplibre.Map({ container: host, style: STYLE_URL, center: camera.center, zoom: camera.zoom, interactive: false, attributionControl: false, fadeDuration: 0, trackResize: false });
    map.on("error", (event) => console.warn("Basemap:", event.error?.message ?? event.error));
    map.once("load", () => {
      for(const p of waterPaintOverrides(map.getStyle()?.layers))map.setPaintProperty(p.id,p.property,p.value);
      setStatus("ready");
    });
    map.on("webglcontextlost", () => setStatus("unavailable"));
    map.on("webglcontextrestored", () => { setStatus(map.loaded() ? "ready" : "loading"); lastSize = lastCamera = ""; if (pending) syncBasemap(...pending); });
    lastSize = lastCamera = "";
    if (pending) syncBasemap(...pending);
  } catch (error) {
    console.warn("Basemap unavailable:", error?.message ?? error);
    map = null;
    setStatus("unavailable");
  }
}

/* Called by every canvas redraw, so that map and simulation move in the same frame. */
export function syncBasemap(W, H, view) {
  pending = [W, H, { s: view.s, ox: view.ox, oy: view.oy }];
  if (!map || !W || !H) return;
  const camera = cameraFor(W, H, view);
  const size = W + "x" + H, key = [size, camera.center[0], camera.center[1], camera.zoom].join();
  if (key === lastCamera) return;
  lastCamera = key;
  host.style.transform = "scaleY(" + camera.scaleY + ")";
  if (size !== lastSize) {
    lastSize = size;
    const extra = 2 * Math.ceil(H * (SLACK - 1) / 2); // even, so that the element stays centred on the same pixel
    host.style.width = W + "px"; host.style.height = H + extra + "px"; host.style.top = -extra / 2 + "px";
    map.resize();
  }
  map.jumpTo({ center: camera.center, zoom: camera.zoom });
  map.redraw();
}

export function setBasemapOpacity(alpha) {
  if (host) host.style.opacity = String(alpha);
}

/* Position, relative to the simulation canvas, at which the basemap draws a coordinate. Used by the alignment test. */
export function basemapScreen(lat, lon) {
  if (!map || !pending) return null;
  const p = map.project([lon, lat]), { scaleY } = cameraFor(...pending);
  const height = parseFloat(host.style.height), top = parseFloat(host.style.top);
  return [p.x, top + height / 2 + (p.y - height / 2) * scaleY];
}
