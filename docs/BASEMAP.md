# Basemap: OpenFreeMap "Dark" with MapLibre GL JS

One basemap: the native Dark style of [OpenFreeMap](https://openfreemap.org) (`https://tiles.openfreemap.org/styles/dark`), with native blue water/river paint overrides, rendered by MapLibre GL JS 6.21.0 (vendored, `web/vendor/maplibre/`). No API key, no CSS filter, no other tile provider and no second map engine. The earlier CARTO, OpenStreetMap raster, OpenTopoMap and Esri layers and their switcher were removed; the opacity slider stays (default 100%).

## How it sits under the simulation

`#basemap` is a MapLibre element under the simulation canvas. It takes no pointer events: pan, zoom and editing stay in Egress, and every canvas redraw moves the map camera in the same frame (`web/basemap.js`, `syncBasemap`). The simulation keeps its own projection (planar metres); nothing in routing, hazards or Relate changed.

MapLibre uses Web Mercator. East-west the two projections agree exactly at the matching zoom; north-south they differ by a factor of about 0.7%, which is applied as a vertical scale of the map element around the screen centre (a geometric transform, not a filter). What remains is second order: the tests measure at most 0.06 px on the three territories near the study areas. Very far from the screen centre at low zoom the residual grows.

While integrating this, an existing defect surfaced: the canvas drawing buffer was not resized when the stage changed height without a window resize (29 px stretch at 1280×800). A `ResizeObserver` now keeps them equal.

## Fallback

Without WebGL 2, MapLibre is not loaded and nothing is contacted: the infrastructure network is drawn on the existing dark background, and the credit reads "Road data © OpenStreetMap contributors". If the map service cannot be reached, the app works the same way. MapLibre 6 requires WebGL 2; a browser with only WebGL 1 gets this fallback.

## Attribution and terms

See [DATA_LICENSES.md](../DATA_LICENSES.md). When the map is loaded, the corner shows "OpenFreeMap © OpenMapTiles Data from OpenStreetMap" with links. The public service has no availability guarantee.

## What has been verified, and what has not

- Chrome (headless, this Mac) and Playwright WebKit: alignment across zoom, drag, off-centre wheel zoom, window resize and a 390 px layout, with a stub style and with the real tiles; no-WebGL and unreachable-service fallbacks.
- CI uses a one-layer stub style instead of the real service (its terms forbid automated collection), so CI checks integration and alignment, not tile content. If a CI engine has no WebGL 2 the test says that rendering was not verified there.
- **Not verified: Safari on a real Mac or iPhone.** The one attempt ran with the Mac's screen locked (window hidden) and the app did not reach "Ready" in 120 s; that says nothing about compatibility. `node tests/real_browser_check.mjs` runs the alignment check in any browser that cannot be automated.
- The production host must serve `.mjs` files with a JavaScript content type; otherwise the map falls back to the dark background.

The water fill is `#173b56` and waterway strokes `#285b79`, applied only to OpenMapTiles water/waterway style layers. Ordinary scenario roads use a neutral slate palette (`#30363d` / `#48515b`) with restrained widths; route and hazard colors remain unchanged. No CSS filter is used.
