---
type: bug
impact: high
effort: med
site: src/index.ts › buildApp
---

# Warn when a standalone server CLI build leaves client assets unbuilt

A linked server build can finish successfully without a subsequent client build. Programmatic callers can build the client in the same process, but a standalone server CLI command exits with no linked scripts or styles. A stale client output directory can hide the problem.

Check by running `vite build --ssr src/server.js` on a linked app with an interactive page in a clean checkout. Compare the rendered asset tags with `vite build --app` using the same server entry.
