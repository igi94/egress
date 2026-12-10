# Changelog

## 1.0.0 — Hackathon Edition (2026-12)

First public release, built for the Relate by Neo4j Hackathon.

- Territorial resilience simulator on real road networks: Paradise (California), Villasimius (Sardinia) and Monterosso al Mare (Liguria).
- Editable obstacles (fire, flood, closed area, closed road), with hypothetical secondary effects: directional smoke and persistent flood damage.
- Map, Graph, Impact and Assistant views over one scenario state, held as a graph in Relate (WASM, in the browser).
- Resilience analysis: compare obstacle removals, singly and in pairs, with evidence and native Relate queries.
- Rail, port, airport and bus station layer, treated as mapped infrastructure rather than service availability.
- Link to the source code on GitHub in the header and at the bottom of the scenario pages.
- Optional assistant (OpenAI or Anthropic key) limited to read-only scenario tools; local checks work without a key.
- Native `.rl` databases per territory plus one complete analysis database, with verification scripts.
