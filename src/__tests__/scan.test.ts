import { Project } from "@marko/compiler/project";
import assert from "assert";
import fs from "fs";
import path from "path";
import url from "url";

import marko from "..";
import { createScanner } from "../scan";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

describe("scan", () => {
  it("collects nested node_modules marko tags from open tag names", () => {
    const filename = path.join(
      __dirname,
      "fixtures/isomorphic-marko-dep/src/template.marko",
    );
    const { scan, invalidate } = createScanner(new Project());
    const imports = scan(filename, fs.readFileSync(filename, "utf8"));

    assert.equal(
      imports,
      [
        '\nimport "test-package/components/implicit-component.marko";',
        '\nimport "test-package/components/class-component.marko";',
      ].join(""),
    );
    const other = createScanner(new Project());
    assert.equal(other.scan(filename, "<div/>"), "");
    invalidate(filename);
    assert.equal(scan(filename, "<div/>"), "");
  });

  it("imports private package tags relative to the scan entry", () => {
    const root = fs.mkdtempSync(path.join(__dirname, "scan-"));
    try {
      const pkg = path.join(root, "node_modules/test-package");
      fs.cpSync(
        path.join(
          __dirname,
          "fixtures/isomorphic-marko-dep/node_modules/test-package",
        ),
        pkg,
        { recursive: true },
      );
      fs.writeFileSync(
        path.join(root, "package.json"),
        JSON.stringify({
          dependencies: { "test-package": "1" },
        }),
      );
      fs.writeFileSync(
        path.join(pkg, "package.json"),
        JSON.stringify({
          name: "test-package",
          exports: { "./marko.json": "./marko.json" },
        }),
      );
      const { scan } = createScanner(new Project({ root }));
      for (const [dir, up] of [
        ["src", ".."],
        ["src/nested", "../.."],
      ]) {
        const filename = path.join(root, dir, "page.marko");
        const imports = scan(filename, "<implicit-component/>");
        const components = `${up}/node_modules/test-package/components`;
        assert.equal(
          imports,
          `\nimport "${components}/implicit-component.marko";` +
            `\nimport "${components}/class-component.marko";`,
        );
      }
      const local = path.join(root, "other/components");
      fs.mkdirSync(local, { recursive: true });
      fs.writeFileSync(path.join(local, "class-component.marko"), "<div/>");
      const other = path.join(root, "other/page.marko");
      assert.equal(
        scan(other, "<implicit-component/>"),
        '\nimport "../node_modules/test-package/components/implicit-component.marko";' +
          `\nimport "${pkg.replaceAll("\\", "/")}/components/class-component.marko";`,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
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
