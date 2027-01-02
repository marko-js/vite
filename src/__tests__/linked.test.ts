import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import marko, { type Options } from "..";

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

  it("writes the same manifest whichever page compiles first", async () => {
    const { createBuilder } = await import("vite");
    const root = fs.mkdtempSync(
      fileURLToPath(new URL("./linked-", import.meta.url)),
    );
    const pages = ["a", "b", "c"];
    try {
      // Their scripts have the same name and code, so only order tells them apart.
      fs.mkdirSync(path.join(root, "tags"));
      fs.writeFileSync(
        path.join(root, "tags/counter.marko"),
        "<let/n=0/><button onClick() { n++ }>${n}</button>",
      );
      for (const page of pages) {
        fs.mkdirSync(path.join(root, page));
        fs.writeFileSync(
          path.join(root, page, "page.marko"),
          "<!doctype html><html><body><counter/></body></html>",
        );
      }
      fs.writeFileSync(
        path.join(root, "index.js"),
        pages
          .map((page) => `export * as ${page} from "./${page}/page.marko";`)
          .join("\n"),
      );
      const manifests = [];
      for (const order of [pages, pages.toReversed()]) {
        const builder = await createBuilder({
          root,
          configFile: false,
          logLevel: "error",
          plugins: [
            {
              name: "compile-order",
              enforce: "pre",
              async transform(_, id) {
                const page = /(\w)\/page\.server-entry\.marko$/.exec(id)?.[1];
                if (page) {
                  await new Promise((resolve) =>
                    setTimeout(resolve, order.indexOf(page) * 100),
                  );
                }
              },
            },
            marko(),
          ],
          environments: {
            ssr: { build: { ssr: path.join(root, "index.js"), outDir: "ssr" } },
          },
        });
        await builder.buildApp();
        manifests.push(
          /__MARKO_MANIFEST__=(.+);/.exec(
            fs.readFileSync(path.join(root, "ssr/index.js"), "utf8"),
          )![1],
        );
      }
      assert.equal(Object.keys(JSON.parse(manifests[0])).length, 3);
      assert.equal(manifests[1], manifests[0]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("explains what a `patches` build needs", async () => {
    const { build, createBuilder } = await import("vite");
    const root = fileURLToPath(
      new URL("./fixtures/isomorphic-patches-basic/", import.meta.url),
    );
    const buildAlone = (options: Options, ssr: boolean, input: string) =>
      build({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [marko(options)],
        build: { ssr, write: false, rolldownOptions: { input } },
      });
    await assert.rejects(
      buildAlone({}, true, "src/index.js"),
      /which this build does not enable/,
    );
    await assert.rejects(
      buildAlone({ patches: true }, true, "src/template.marko"),
      /needs the server and browser built together/,
    );
    // Storybook builds an app's config for the browser alone.
    await buildAlone({ patches: true }, false, "src/template.marko");
    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [
        marko({ patches: true, translator: path.join(root, "translator.js") }),
      ],
      environments: { ssr: { input: "src/index.js" } },
    });
    await assert.rejects(
      builder.buildApp(),
      /needs a Marko runtime with patch support/,
    );
  });

  it("names a `patches` build by its server templates and browser files", async () => {
    const { createBuilder } = await import("vite");
    const root = fs.mkdtempSync(
      fileURLToPath(new URL("./patches-", import.meta.url)),
    );
    try {
      const write = (file: string, source: string) =>
        fs.writeFileSync(path.join(root, file), source);
      const page = (title: string) =>
        `client import "./client.js"\n<let/n=0/>\n<h1>${title}</h1>`;
      write(
        "server.js",
        'export * from "@marko/vite/patch"; export { default } from "./page.marko";',
      );
      write("page.marko", page("One"));
      write("client.js", 'console.log("one");');
      let builds = 0;
      const buildId = async () => {
        const builder = await createBuilder({
          root,
          configFile: false,
          logLevel: "silent",
          plugins: [marko({ patches: true })],
          environments: {
            ssr: { input: "server.js", build: { outDir: "dist/server" } },
            client: { build: { outDir: "dist/client" } },
          },
        });
        await builder.buildApp();
        const server = pathToFileURL(path.join(root, "dist/server/server.js"));
        const { default: page } = await import(`${server}?${++builds}`);
        // A patch's first line names its build.
        return (await page.patch({})).split("\n")[0];
      };
      const first = await buildId();
      assert.match(first, /^[\w-]{8}$/);
      assert.equal(await buildId(), first);
      write("client.js", 'console.log("two");');
      const second = await buildId();
      assert.notEqual(second, first);
      write("page.marko", page("Two"));
      assert.notEqual(await buildId(), second);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

function clientCode(root: string) {
  const assets = path.join(root, "dist/client/assets");
  return fs
    .readdirSync(assets)
    .filter((file) => file.endsWith(".js"))
    .map((file) => fs.readFileSync(path.join(assets, file), "utf8"))
    .join("\n");
}
