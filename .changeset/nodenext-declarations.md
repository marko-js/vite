---
"@marko/vite": minor
---

Declare `@marko/vite` as an ES module so TypeScript recognizes the default import as a callable plugin in NodeNext projects. The runtime entry remains `dist/index.mjs`.

Only the public declaration is included in the package. Import types such as `Options` from `@marko/vite`. Deep imports of internal declarations under `@marko/vite/dist/` no longer resolve.

CommonJS configs checked with `module: "node16"` or `module: "node18"` can now report TS1479. Rename the config to `vite.config.mts` or use `module: "nodenext"` with TypeScript 5.8 or newer on a Node version that supports requiring ES modules.
