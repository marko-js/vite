import assert from "node:assert/strict";
import path from "node:path";

import { defineConfig } from "vite";

export default defineConfig({
  cacheDir: "node_modules/.vite",
  resolve: {
    alias: { linked: path.join(import.meta.dirname, "src/linked.marko") },
  },
  optimizeDeps: { include: ["linked"] },
  dev: { sourcemap: { css: true } },
  plugins: [
    {
      name: "check-style-sources",
      apply: "serve",
      enforce: "pre",
      transform(_, id) {
        if (id.includes(".module.css")) {
          assert.ok(id.endsWith(".module.css"), id);
          const [source] = this.getCombinedSourcemap().sources;
          assert.match(source ?? "", /\.marko$/);
        }
      },
    },
  ],
});
