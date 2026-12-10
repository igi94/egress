# Release checks (2026-12-09)

What was run on the code of this release (application commit `8f580a2` plus the four interface fixes below, documentation and test updates), on one machine: Apple M1, 8 GB RAM, macOS (Darwin 27.2.0), Node v25.3.0, Python 3.13, `relate-db` 1.5.0, Google Chrome 158 headless and Playwright WebKit 27.2 through `playwright-core` 1.x. Each line below is a command that was run and its result; nothing is copied from earlier reports.

## Databases

| Check | Result |
|---|---|
| Rebuild the three territory files from scratch into an empty folder (`scripts/build_territory_dbs.py --output …`) | Built and verified: 26 parity queries per file (22 base graph, 4 transport). Index, graph counts and every query digest equal to the committed `databases/index.json`; only the file bytes differ, as documented (the storage engine writes internal metadata) |
| Rebuild the Monterosso analysis file from scratch (`scripts/build_analysis_db.py --output …`) | Built and verified: 32 metric rows, 56 membership sets, 7,389 member IDs, 142 named-query results (5,227 rows). Same analysis ID `an_19232ef6bae980` and identical `wasm_expected.json` and `queries.json` as the committed files |
| `scripts/build_territory_dbs.py --verify-only` | Passed for `paradise.rl`, `villasimius.rl`, `monterosso.rl` |
| `scripts/build_analysis_db.py --verify-only` | Passed |
| `tests/analysis_db.py` | 28 checks passed, including tamper detection on a copy |
| `scripts/verify_scenarios_native.py` | 12 of 12 scenarios verified: 26 parity queries each, isolated junctions and assets equal to an independent Python graph search, original files unchanged. Output: `reports/scenario_equivalence.json` (regenerated) |

## Engine, data and assistant (Node and Python)

All passed: `routing.cjs`, `validate_data.py` (3 territories), `relate_capabilities`, `road_projection`, `graph_projection_data`, `relation_view`, `assistant`, `assistant_resilience`, `resilience_unit` (40,783 exact comparisons against an independent oracle), `resilience_store` (50 assertions), `resilience_wasm` (150 seeded graphs on the real engine, 26,170 exact comparisons, 0 mismatches), `transport_unit`, `hazard_editor_unit`, `preset_loader_unit`, `desktop_workspace_unit`, `desktop_workspace_controller`, `exit_access`, `map_pinch`, `secondary_hazards`, `secondary_hazards_wasm`, `showcase_presets_wasm`, `wasm_all` (all three territories), `DEPENDENCY_FIXTURE=1 wasm.mjs`, `transport.mjs` and `shared_dependencies.mjs` for each territory, `analysis_compare`, `analysis_compare_wasm`, `test_pipeline.py` (12 tests).

Benchmark: `tests/resilience_benchmark.mjs --reps=3`, 12 scenarios, results in [Resilience benchmark](RESILIENCE_BENCHMARK.md).

## Browser (headless Chrome and Playwright WebKit)

Every suite below was run on both engines after the fixes. Playwright WebKit is the Safari engine but not Safari itself; no physical phone was used.

| Suite | Result |
|---|---|
| `browser_multimodal.mjs` | Passed |
| `browser_basemap.mjs` | Passed (stub style; app usable with the map service unreachable) |
| `analysis_compare_browser.mjs` | Passed, 42 checks |
| `shared_dependencies_browser.mjs` | Passed, 30 checks |
| `browser.mjs` | Passed (library, impact groups, map and graph touch, previews, assistant, secondary effects, ten territory switches) |
| `resilience_browser.mjs` | Passed, 125 assertions |
| `desktop_workspace_browser.mjs` | Passed |

The browser suites now use a small Node static server (`tests/static_server.mjs`). With `python3 -m http.server` the test browser occasionally failed to load `app.js` under parallel requests; serving `web/` with Python for normal use, as the README says, is unaffected. Three suites were brought up to date with the current interface: the resilience analysis now runs by itself when Impact opens, and preset numbers changed with the current presets.

### Interface issues found and fixed

1. **Narrow phones.** In Chrome's phone emulation at 320, 360 and 390 px, after a guided assistant answer the page laid out at 415 px, because the conversation title in the assistant toolbar kept its full text width; the *Result details* close button then sat partly or fully outside the screen. Fixed in `web/style.css` (`#aiChatTitle` now shrinks); checked at 320, 360, 390 and 430 px: page width equals screen width and the close button is the element under its own centre. Not checked on a physical phone.
2. **Desktop workspace.** While the window switched between phone and desktop widths, the graph library threw `Sigma: Container has no width` when the graph container was hidden, and the app fell back to its simpler graph renderer. Fixed by creating the Sigma renderer with `allowInvalidContainer: true` in `web/app.js`; the graph is resized when it becomes visible again.

3. **Compare menu on phones (WebKit).** In Playwright WebKit at 390 px the *Compare* select in the resilience card was 22 px high (WebKit ignores `min-height` on a native select). It now uses the same styled select as *Measure*: 44 px.
4. **Desktop to phone width (WebKit).** Narrowing a desktop window below the desktop breakpoint left the desktop layout in place in WebKit, which can report a stale media-query result inside the `resize` event. The workspace now also listens to the media query's own `change` event.

## Assistant with real keys (manual)

On 2026-12-09, Monterosso preset "Station access cut", question: *In this scenario, how many mapped buildings lose road access to the model exits? Which single obstacle removal recovers the most buildings, and what happens if both are removed? Show a table.* Keys were read from a local file, typed into the settings dialog by the test script and never printed.

| Provider and model | Requests | Answer |
|---|---|---|
| OpenAI `gpt-6-luna` | all HTTP 200 | 255 buildings lose access; flood removal recovers 249, landslide removal 241, both 255; overlap 235; one table from the tool results. 19 s |
| Anthropic `claude-haiku-5-5` | all HTTP 200 | Same numbers (255, 249, 241, 255, overlap 235, only together 0); one table from the tool results. 8 s |

In both runs the key was not written to `localStorage` (it stays in `sessionStorage`). One mistake was observed in model prose: the OpenAI answer named the obstacles with the wrong internal ids (h001, h002 instead of h003, h004) while the labels and all numbers were correct. Tables and charts are built from tool results, not from model text.

## Secrets and personal data

| Check | Result |
|---|---|
| Local API key values searched byte for byte in the working tree (all files, binaries included) and in every blob of every ref | Not found |
| `scripts/audit_release.py` (key and token patterns over the full history) | No key or token pattern found. It flags private session links in old commit messages and in internal documents that are not part of the public release |
| E-mail addresses in tracked files | Only upstream maintainers in `web/vendor/relate/THIRDPARTY-NOTICES.md` |
| Native `.rl` files searched for e-mail addresses and key patterns | Not found |

This is a focused check, not a full security audit.
