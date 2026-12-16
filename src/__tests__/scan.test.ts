import assert from "assert";
import fs from "fs";
import path from "path";
import url from "url";

import marko from "..";
import { scan } from "../scan";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

describe("scan", () => {
  it("collects nested node_modules marko tags from open tag names", () => {
    const filename = path.join(
      __dirname,
      "fixtures/isomorphic-marko-dep/src/template.marko",
    );
    const imports = scan(filename, fs.readFileSync(filename, "utf8"));

    assert.equal(
      imports,
      [
        '\nimport "test-package/components/implicit-component.marko";',
        '\nimport "test-package/components/class-component.marko";',
      ].join(""),
    );
  });

  it("keeps Class API load imports eager after dependency discovery in dev", async () => {
    const { createServer } = await import("vite");
    const server = await createServer({
      root: path.join(__dirname, "fixtures/isomorphic-link-assets-class"),
      plugins: [marko()],
      server: { middlewareMode: true, ws: false, watch: null },
      optimizeDeps: { force: true, entries: ["src/lazy.marko"] },
      logLevel: "error",
    });
    try {
      const { client } = server.environments;
      await client.depsOptimizer!.scanProcessing;
      const result = await client.transformRequest("/src/lazy.marko");
      assert.ok(result);
      assert.doesNotMatch(result.code, /load-tag-browser/);
    } finally {
      await server.close();
    }
  });
});
