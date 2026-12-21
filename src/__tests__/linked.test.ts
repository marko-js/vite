import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import marko from "..";

describe("linked app builds", () => {
  it("keeps template side effects when Vite reloads the config per environment", async () => {
    const { createBuilder } = await import("vite");
    const root = fileURLToPath(
      new URL("./fixtures/isomorphic-side-effects/", import.meta.url),
    );
    // An inline plugin would share the same instance across config loads.
    const builder = await createBuilder({
      root,
      configFile: path.join(root, "app.config.mts"),
      logLevel: "error",
      builder: {},
      environments: {
        ssr: {
          build: {
            ssr: path.join(root, "src/index.js"),
            outDir: "dist/server",
          },
        },
        client: { build: { outDir: "dist/client" } },
      },
    });
    await builder.buildApp();
    const code = clientCode(root);
    assert.ok(code.includes("explicit-side-effect"));
    assert.ok(code.includes("nested-side-effect"));
    assert.ok(!code.includes("server-only"));
  });

  it("respects explicit tree-shaking settings after a resolution probe", async () => {
    const { createBuilder } = await import("vite");
    const root = fileURLToPath(
      new URL("./fixtures/isomorphic-side-effects/", import.meta.url),
    );
    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [
        marko(),
        {
          name: "keep-setup",
          resolveId(id, importer, options) {
            if (id.endsWith("/server-only.js"))
              return this.resolve(id, importer, options);
          },
          transform(code, id) {
            if (id.endsWith("/server-only.js"))
              return { code, moduleSideEffects: "no-treeshake" };
          },
        },
      ],
      environments: {
        ssr: { input: "src/index.js", build: { outDir: "dist/server" } },
        client: {
          build: {
            outDir: "dist/client",
            rolldownOptions: {
              treeshake: {
                moduleSideEffects(id) {
                  if (id.endsWith("/impure-lib/index.js")) return true;
                },
              },
            },
          },
        },
      },
    });
    await builder.buildApp();
    const code = clientCode(root);
    assert.ok(code.includes("server-only"));
    assert.ok(code.includes("impure-lib"));
  });

  for (const first of ["page", "client entry", "named template import"]) {
    it(`keeps shared setup when the ${first} loads first`, async () => {
      const { createBuilder } = await import("vite");
      const root = fs.mkdtempSync(
        fileURLToPath(new URL("./effects-", import.meta.url)),
      );
      try {
        const templateOnly = first === "named template import";
        const write = (file: string, source: string) =>
          fs.writeFileSync(path.join(root, file), source);
        write("server.js", 'export { default } from "./page.marko";');
        write(
          "page.marko",
          `${templateOnly ? 'client import "./init.js"' : ""}
import { name } from "./shared.js"
<let/n=0/>
<button onClick(){ n++; console.log(name) }>\${n}</button>`,
        );
        write(
          "admin.js",
          first === "client entry"
            ? 'import("./init.js");'
            : 'import "./init.js";',
        );
        write("init.js", 'import "./shared.js"; console.log("admin-init");');
        write(
          "shared.js",
          'import "./setup.js"; import "test-package"; export const name = "shared";',
        );
        write("setup.js", 'console.log("shared-setup");');
        fs.mkdirSync(path.join(root, "node_modules/test-package"), {
          recursive: true,
        });
        write(
          "node_modules/test-package/package.json",
          '{"name":"test-package","sideEffects":false}',
        );
        write(
          "node_modules/test-package/index.js",
          'console.log("package-pruned");',
        );

        // Let one path finish parsing the shared dependency before opening the other.
        const ready = Promise.withResolvers<void>();
        const waitFor =
          first === "client entry" ? "/page.client-entry.marko" : "/init.js";
        const builder = await createBuilder({
          root,
          configFile: false,
          logLevel: "silent",
          plugins: [
            marko(),
            {
              name: "order-client-imports",
              transform(_, id) {
                if (this.environment.name === "client" && id.endsWith(waitFor))
                  return ready.promise;
              },
              moduleParsed({ id }) {
                if (
                  this.environment.name === "client" &&
                  id.endsWith("/setup.js")
                )
                  ready.resolve();
              },
            },
          ],
          environments: {
            ssr: { input: "server.js", build: { outDir: "dist/server" } },
            client: {
              input: templateOnly ? undefined : "admin.js",
              build: { outDir: "dist/client" },
            },
          },
        });
        await builder.buildApp();
        const code = clientCode(root);
        assert.ok(code.includes("admin-init"));
        assert.ok(code.includes("shared-setup"));
        assert.ok(!code.includes("package-pruned"));
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

function clientCode(root: string) {
  const assets = path.join(root, "dist/client/assets");
  return fs
    .readdirSync(assets)
    .filter((file) => file.endsWith(".js"))
    .map((file) => fs.readFileSync(path.join(assets, file), "utf8"))
    .join("\n");
}
