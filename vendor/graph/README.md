# Road graph renderer

The static site serves the ESM bundle locally and loads it when the Graph tab is opened. `LICENSES.txt` contains the bundled projects' notices.

To rebuild, install `sigma@3.0.2`, `graphology@0.26.0`, `graphology-layout-forceatlas2@0.10.1` and `esbuild@0.25.12` in a temporary directory. Add this entry file there.

```js
export { default as Sigma } from "sigma";
export { MultiDirectedGraph } from "graphology";
export { default as forceAtlas2 } from "graphology-layout-forceatlas2";
export { EdgeArrowProgram } from "sigma/rendering";
```

Bundle the entry with esbuild using `--bundle --format=esm --minify`. Copy the result to `web/vendor/graph/sigma.js` and refresh the notices alongside it when versions change.
