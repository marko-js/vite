import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import marko from "..";

const here = fileURLToPath(new URL(".", import.meta.url));

describe("Vite environments", () => {
  let vite: typeof import("vite");
  before(async () => {
    vite = await import("vite");
  });

  it("links both servers and their bare imports to the main client across config reloads", async () => {
    const root = fs.mkdtempSync(path.join(here, "linked-"));
    try {
      // An inline plugin would share the same closure across config loads.
      fs.writeFileSync(
        path.join(root, "vite.config.mts"),
        'import marko from "../../index.ts"; export default { plugins: [marko()] };',
      );
      const environments: Record<string, import("vite").EnvironmentOptions> = {
        client: { build: { outDir: "client" } },
        worker: {
          consumer: "client",
          build: {
            outDir: "worker",
            rolldownOptions: { input: path.join(root, "worker.js") },
          },
        },
      };
      fs.writeFileSync(
        path.join(root, "worker.js"),
        'console.log("worker-entry");',
      );
      const servers = ["edge", "node"];
      for (const name of servers) {
        const entry = path.join(root, name + ".js");
        fs.writeFileSync(entry, `export { default } from "./${name}.marko";`);
        fs.writeFileSync(
          path.join(root, name + ".marko"),
          `import "./${name}-effect.js";
<let/count=0/>
<button onClick(){count++}>\${count}</button>`,
        );
        fs.writeFileSync(
          path.join(root, name + "-effect.js"),
          `import "./nested.js"; console.log("${name}-effect");`,
        );
        environments[name] = {
          consumer: "server",
          build: { ssr: entry, outDir: name, sourcemap: true },
        };
      }
      fs.writeFileSync(
        path.join(root, "nested.js"),
        'console.log("nested-effect");',
      );
      const builder = await vite.createBuilder({
        root,
        logLevel: "error",
        // A framework can build one server and leave the other pages to Marko.
        builder: {
          async buildApp(app) {
            await app.build(app.environments.edge);
          },
        },
        environments,
      });
      await builder.buildApp();
      function output(name: string) {
        const dir = path.join(root, name);
        return fs
          .readdirSync(dir, { recursive: true, encoding: "utf8" })
          .filter((file) => /\.m?js$/.test(file))
          .map((file) => fs.readFileSync(path.join(dir, file), "utf8"))
          .join("\n");
      }
      const client = output("client");
      for (const name of servers) {
        const server = output(name);
        assert.match(server, /var __MARKO_MANIFEST__=/);
        assert.doesNotMatch(server, /__MARKO_PATCH_BUILD__/);
        assert.match(server, /\/\/# sourceMappingURL=.+\.map\s*$/);
        assert.ok(client.includes(name + "-effect"));
      }
      assert.match(client, /nested-effect/);
      assert.match(output("worker"), /worker-entry/);

      fs.writeFileSync(
        path.join(root, "worker.js"),
        'console.log("worker-edit");',
      );
      fs.writeFileSync(
        path.join(root, "edge-effect.js"),
        'console.log("edge-edit");',
      );
      await builder.buildApp();
      assert.match(output("worker"), /worker-edit/);
      assert.match(output("client"), /edge-edit/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  for (const custom of [true, false]) {
    it(
      custom
        ? "defers to a builder supplied by another plugin"
        : "refreshes linked pages across app builds",
      async () => {
        const root = fs.mkdtempSync(path.join(here, "app-"));
        try {
          const builds: string[] = [];
          const entry = path.join(root, "index.js");
          fs.writeFileSync(entry, 'export { default } from "./page.marko";');
          const builder = await vite.createBuilder({
            root,
            configFile: false,
            logLevel: "silent",
            plugins: [
              marko(),
              {
                name: "app",
                config() {
                  if (custom)
                    return {
                      builder: {
                        async buildApp(app) {
                          const { ssr, client } = app.environments;
                          const input =
                            client.config.build.rolldownOptions.input;
                          await app.build(ssr);
                          if (input) await app.build(client);
                        },
                      },
                    };
                },
                buildStart() {
                  builds.push(this.environment.name);
                },
              },
            ],
            environments: {
              ssr: { input: "index.js", build: { outDir: "server" } },
              client: { build: { outDir: "browser" } },
            },
          });
          for (const text of ["before", "after"]) {
            fs.writeFileSync(path.join(root, "page.marko"), `<h1>${text}</h1>`);
            await builder.buildApp();
            assert.deepEqual(builds, ["ssr", "client"]);
            assert.equal(
              builder.environments.client.config.build.rolldownOptions.input,
              undefined,
            );
            builds.length = 0;
            const output = fs.readFileSync(
              path.join(root, "server/index.js"),
              "utf8",
            );
            assert.ok(output.includes(text));
            assert.equal(output.match(/var __MARKO_MANIFEST__=/g)?.length, 1);
          }
        } finally {
          fs.rmSync(root, { recursive: true, force: true });
        }
      },
    );
  }

  it("requires a completed server build before the linked client", async () => {
    const root = path.join(here, "fixtures/isomorphic-side-effects");
    const builder = await vite.createBuilder({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [marko()],
      builder: {
        async buildApp(app) {
          await app.build(app.environments.worker);
          await app.build(app.environments.client);
        },
      },
      environments: {
        ssr: { input: "src/index.js" },
        worker: {
          consumer: "client",
          input: "src/template.marko",
          build: { write: false },
        },
      },
    });
    await assert.rejects(
      builder.buildApp(),
      /Build a server environment before the linked client/,
    );
  });

  it("rejects a page built after the client", async () => {
    const root = fs.mkdtempSync(path.join(here, "late-"));
    try {
      fs.writeFileSync(
        path.join(root, "server.js"),
        'export {default} from "./page.marko"',
      );
      fs.writeFileSync(path.join(root, "page.marko"), "<p>server</p>");
      const builder = await vite.createBuilder({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [marko()],
        builder: {
          async buildApp(app) {
            const { ssr, client, edge } = app.environments;
            await app.build(ssr);
            await app.build(client);
            await app.build(edge);
          },
        },
        environments: {
          ssr: { input: "server.js" },
          edge: { consumer: "server", input: "server.js" },
        },
      });
      await assert.rejects(
        builder.buildApp(),
        /Build Marko pages before the linked client/,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("explains why linked builds cannot watch a fixed set of client inputs", async () => {
    const root = path.join(here, "fixtures/isomorphic-side-effects");
    const builder = await vite.createBuilder({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [marko()],
      build: { watch: {} },
      environments: {
        ssr: { build: { ssr: path.join(root, "src/index.js") } },
        client: {},
      },
    });
    await assert.rejects(
      builder.buildApp(),
      /Linked Marko builds cannot use --watch/,
    );
  });

  it("builds a browser preview even when the app config includes a server", async () => {
    const root = path.join(here, "fixtures/browser-basic");
    await vite.build({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [marko()],
      build: { write: false },
      environments: { ssr: { build: { ssr: "missing-server.js" } } },
    });
  });

  for (const entry of [
    "input",
    "string",
    "array",
    "named",
    "shared",
    "index.html",
  ]) {
    it(`adds pages alongside the client's own ${entry}`, async () => {
      const root = fs.mkdtempSync(path.join(here, "mixed-"));
      try {
        const input = path.join(root, "main.js");
        fs.writeFileSync(
          input,
          'import "./setup.js"; import Card from "./card.marko"; console.log("own-client", Card);',
        );
        fs.writeFileSync(
          path.join(root, "setup.js"),
          'console.log("setup-effect")',
        );
        fs.writeFileSync(path.join(root, "card.marko"), "<p>client-card</p>");
        fs.writeFileSync(
          path.join(root, "server.js"),
          'export { default } from "./page.marko";',
        );
        fs.writeFileSync(
          path.join(root, "page.marko"),
          "<let/count=0/>\n<button onClick(){ count++ }>server ${count}</button>",
        );
        if (entry === "index.html")
          fs.writeFileSync(
            path.join(root, entry),
            '<script type="module" src="/main.js"></script>',
          );
        const inputs: Record<
          string,
          import("vite").Rolldown.InputOptions["input"]
        > = {
          string: input,
          array: [input],
          named: { custom: input, "page.marko": input },
        };
        const builder = await vite.createBuilder({
          root,
          configFile: false,
          logLevel: "silent",
          plugins: [marko()],
          build:
            entry === "shared" ? { rolldownOptions: { input: [input] } } : {},
          environments: {
            client: {
              input: entry === "input" ? input : undefined,
              build: {
                outDir: "browser",
                rolldownOptions: inputs[entry]
                  ? { input: inputs[entry] }
                  : undefined,
              },
            },
            ssr: {
              build: { ssr: path.join(root, "server.js"), outDir: "server" },
            },
          },
        });
        const options =
          builder.environments.client.config.build.rolldownOptions;
        const before = options.input;
        await builder.buildApp();
        assert.deepEqual(options.input, before);
        if (entry === "named") await builder.buildApp();
        const browser = path.join(root, "browser");
        const files = fs.readdirSync(browser, {
          recursive: true,
          encoding: "utf8",
        });
        const client = files
          .filter((file) => file.endsWith(".js"))
          .map((file) => fs.readFileSync(path.join(browser, file), "utf8"))
          .join("\n");
        assert.match(client, /own-client/);
        assert.match(client, /client-card/);
        assert.match(client, /setup-effect/);
        if (entry === "named")
          assert.ok(files.some((file) => file.includes("custom-")));
        if (entry === "index.html") assert.ok(files.includes("index.html"));
        const server = fs.readFileSync(
          path.join(root, "server/server.js"),
          "utf8",
        );
        assert.match(server, /__MARKO_MANIFEST__/);
        assert.ok(
          files.some(
            (file) =>
              file.endsWith(".js") &&
              server.includes(file.replaceAll("\\", "/")),
          ),
        );
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }

  for (const input of [undefined, "main.js"]) {
    it(`builds a shared build.ssr entry only for the server with ${input ? "a" : "no"} client input`, async () => {
      const root = fs.mkdtempSync(path.join(here, "shared-ssr-"));
      try {
        fs.writeFileSync(
          path.join(root, "server.js"),
          'console.log("server-code"); export { default } from "./page.marko";',
        );
        fs.writeFileSync(
          path.join(root, "page.marko"),
          '<let/n=0/>\n<button onClick(){ n++; console.log("page-click") }>${n}</button>',
        );
        fs.writeFileSync(
          path.join(root, "main.js"),
          'console.log("own-client");',
        );
        const builder = await vite.createBuilder({
          root,
          configFile: false,
          logLevel: "silent",
          plugins: [marko()],
          build: { ssr: path.join(root, "server.js") },
          environments: {
            client: { input, build: { outDir: "browser" } },
            ssr: { build: { outDir: "server" } },
          },
        });
        await builder.buildApp();
        const assets = path.join(root, "browser/assets");
        const client = fs
          .readdirSync(assets)
          .map((file) => fs.readFileSync(path.join(assets, file), "utf8"))
          .join("\n");
        assert.ok(!client.includes("server-code"));
        assert.ok(client.includes("page-click"));
        assert.equal(client.includes("own-client"), !!input);
        const server = fs.readFileSync(
          path.join(root, "server/server.js"),
          "utf8",
        );
        assert.ok(server.includes("server-code"));
        assert.match(server, /__MARKO_MANIFEST__/);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }

  it("links pages a plugin loads before the dev server is ready", async () => {
    const root = fs.mkdtempSync(path.join(here, "startup-"));
    let server: import("vite").ViteDevServer | undefined;
    try {
      fs.writeFileSync(
        path.join(root, "server.js"),
        'export default await Promise.all([import("./a.marko"), import("./b.marko")]);',
      );
      for (const name of ["a", "b"])
        fs.writeFileSync(
          path.join(root, name + ".marko"),
          "<let/n=0/>\n<button onClick(){ n++ }>${n}</button>",
        );
      server = await vite.createServer({
        root,
        configFile: false,
        logLevel: "silent",
        cacheDir: ".vite",
        server: { middlewareMode: true, ws: false },
        plugins: [
          marko(),
          {
            name: "load-early",
            async configureServer(server) {
              await server.ssrLoadModule("/server.js");
            },
          },
        ],
      });
      const { client } = server.environments;
      for (const name of ["a", "b"]) {
        const page = await client.transformRequest(`/${name}.marko`);
        const deps = page!.code.match(/\/\.vite\/deps\/[^"]+/g);
        assert.ok(deps);
        for (const dep of deps) assert.ok(await client.transformRequest(dep));
      }
    } finally {
      await server?.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("finds the server runtime before a server that bundles its deps loads a page", async () => {
    const root = fs.mkdtempSync(path.join(here, "server-deps-"));
    let server: import("vite").ViteDevServer | undefined;
    try {
      fs.writeFileSync(
        path.join(root, "page.marko"),
        "class { onCreate() { this.state = { n: 0 }; } }\n<button>${state.n}</button>",
      );
      server = await vite.createServer({
        root,
        configFile: false,
        logLevel: "silent",
        cacheDir: ".vite",
        server: { middlewareMode: true, ws: false },
        plugins: [marko()],
        environments: {
          client: { optimizeDeps: { noDiscovery: true } },
          ssr: {
            resolve: { noExternal: true },
            optimizeDeps: { noDiscovery: false },
          },
        },
      });
      const { ssr } = server.environments;
      const optimizer = ssr.depsOptimizer!;
      const getDeps = () =>
        Object.keys({
          ...optimizer.metadata.optimized,
          ...optimizer.metadata.discovered,
        }).sort();
      await optimizer.init();
      await optimizer.scanProcessing;
      const deps = getDeps();
      const page = await ssr.transformRequest("/page.marko");
      assert.match(page!.code, /hot-reload/);
      assert.deepEqual(getDeps(), deps);
      // Vite can still be writing these when it closes.
      await Promise.all(
        Object.values(optimizer.metadata.discovered).map(
          (dep) => dep.processing,
        ),
      );
    } finally {
      await server?.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps user HTML independent of the runtime asset base and trims lazy CSS paths", async () => {
    const root = fs.mkdtempSync(path.join(here, "asset-base-"));
    try {
      fs.writeFileSync(
        path.join(root, "index.html"),
        '<script type="module" src="/main.js"></script>',
      );
      fs.writeFileSync(
        path.join(root, "main.js"),
        'import logo from "./logo.svg"; console.log(logo)',
      );
      fs.writeFileSync(path.join(root, "logo.svg"), "<svg/>");
      fs.writeFileSync(
        path.join(root, "server.js"),
        'export {default} from "/page.marko"',
      );
      fs.writeFileSync(
        path.join(root, "page.marko"),
        'import Child from "./lazy.marko" with { load: "render" }\n<Child/>',
      );
      fs.writeFileSync(
        path.join(root, "lazy.marko"),
        "<style>button{color:blue}</style>\n<let/n=0/>\n<button onClick(){n++}>${n}</button>",
      );
      const page = path.join(root, "page.marko").replaceAll("\\", "/");
      fs.writeFileSync(
        path.join(root, "vite.config.mts"),
        `import marko from "../../index.ts";
        export default {
          plugins: [marko({
            basePathVar: "assetsBasePath",
            isEntry: file => file === ${JSON.stringify(page)}
          })]
        };`,
      );
      const builder = await vite.createBuilder({
        root,
        logLevel: "silent",
        build: { assetsInlineLimit: 0, assetsDir: "static" },
        environments: {
          ssr: { input: "server.js", build: { outDir: "ssr" } },
          client: { build: { outDir: "client" } },
        },
      });
      await builder.buildApp();
      const browser = path.join(root, "client");
      const html = fs.readFileSync(path.join(browser, "index.html"), "utf8");
      const script = html.match(/src="\/(static\/index-[^"]+\.js)"/);
      assert.ok(script);
      assert.doesNotMatch(
        fs.readFileSync(path.join(browser, script[1]), "utf8"),
        /\$mbp/,
      );
      const server = fs.readFileSync(path.join(root, "ssr/server.js"), "utf8");
      const css = fs
        .readdirSync(path.join(browser, "static"))
        .find((name) => name.endsWith(".css"));
      assert.ok(css && server.includes(css));
      assert.ok(!server.includes("static/" + css));
      assert.doesNotMatch(server, /static\/page.marko-/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("respects disabled dependency optimization in jsdom tests", async () => {
    const config = await vite.resolveConfig(
      {
        configFile: false,
        plugins: [marko()],
        optimizeDeps: { noDiscovery: true, include: [] },
      },
      "serve",
    );
    assert.deepEqual(config.environments.client.optimizeDeps.include, []);
  });

  for (const entry of ["index.html", "input", "linked"]) {
    it(`links lazy assets in dev with any client input (${entry})`, async () => {
      const root = fs.mkdtempSync(path.join(here, "lazy-"));
      try {
        if (entry === "index.html")
          fs.writeFileSync(path.join(root, entry), "");
        fs.writeFileSync(
          path.join(root, "page.marko"),
          'import Child from "./child.marko" with { load: "render" }\n<let/n=0>\n<div><Child/></div>',
        );
        fs.writeFileSync(
          path.join(root, "child.marko"),
          "<let/n=0>\n<button onClick(){n++}>${n}</button>",
        );
        const server = await vite.createServer({
          root,
          configFile: false,
          logLevel: "error",
          server: { middlewareMode: true, watch: null, ws: false },
          optimizeDeps: { noDiscovery: true, include: [] },
          plugins: [
            marko(),
            {
              name: "client-entry",
              configEnvironment(name) {
                if (entry === "input" && name === "client")
                  return { input: "main.js" };
              },
            },
          ],
        });
        try {
          const page =
            await server.environments.ssr.transformRequest("/page.marko");
          assert.ok(page);
          assert.equal(page.code.includes("marko-link-assets.mjs"), true);
        } finally {
          await server.close();
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }

  it("emits a server-only asset when the project root is relative", async () => {
    const dir = path.join(here, "fixtures/isomorphic-ssr-asset");
    const outDir = fs.mkdtempSync(path.join(here, "assets-"));
    try {
      const builder = await vite.createBuilder({
        root: path.relative(process.cwd(), dir),
        configFile: false,
        logLevel: "error",
        plugins: [marko()],
        build: { outDir, emptyOutDir: false, assetsInlineLimit: 0 },
        environments: {
          ssr: { build: { ssr: path.join(dir, "src/index.js") } },
        },
      });
      await builder.buildApp();
      const assets = path.join(outDir, "assets");
      const image = fs
        .readdirSync(assets)
        .find((file) => file.endsWith(".svg"));
      assert.ok(image);
      assert.deepEqual(
        fs.readFileSync(path.join(assets, image)),
        fs.readFileSync(path.join(dir, "src/image.svg")),
      );
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("emits server assets from sibling workspaces even when their names share a prefix", async () => {
    const dir = fs.mkdtempSync(path.join(here, "siblings-"));
    try {
      const root = path.join(dir, "app");
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, "page.marko"), "<p>image</p>");
      fs.writeFileSync(
        path.join(root, "server.js"),
        'import a from "../app-ui.svg"; import b from "../ui.svg"; console.log(a, b); export {default} from "./page.marko"',
      );
      fs.writeFileSync(path.join(dir, "app-ui.svg"), "<svg/>");
      fs.writeFileSync(path.join(dir, "ui.svg"), "<svg></svg>");
      const builder = await vite.createBuilder({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [marko()],
        build: { assetsInlineLimit: 0 },
        environments: { ssr: { input: "server.js" } },
      });
      await builder.buildApp();
      assert.equal(
        fs
          .readdirSync(path.join(root, "dist/assets"))
          .filter((file) => file.endsWith(".svg")).length,
        2,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds standalone server and client templates concurrently", async () => {
    const root = path.join(here, "fixtures/browser-basic");
    const templates = new Map<string, string>();
    const input = path.join(root, "src/template.marko");
    const builder = await vite.createBuilder({
      root,
      configFile: false,
      logLevel: "error",
      plugins: [
        marko(),
        {
          name: "inspect-template",
          transform(code, id) {
            if (id.endsWith("/src/template.marko"))
              templates.set(this.environment.name, code);
          },
        },
      ],
      environments: {
        edge: {
          consumer: "server",
          build: { write: false, ssr: true, rolldownOptions: { input } },
        },
        worker: {
          consumer: "client",
          build: { write: false, rolldownOptions: { input } },
        },
      },
    });
    await Promise.all([
      builder.build(builder.environments.edge),
      builder.build(builder.environments.worker),
    ]);
    assert.match(templates.get("edge")!, /runtime\/html\//);
    assert.match(templates.get("worker")!, /runtime\/vdom\//);
  });

  it("refreshes a queried server template by its original URL", async () => {
    const root = fs.mkdtempSync(path.join(here, "query-"));
    const page = path.join(root, "page.marko");
    const url = "/page.marko?variant=a";
    const update = Promise.withResolvers<void>();
    const server = await vite.createServer({
      root,
      configFile: false,
      logLevel: "error",
      server: { middlewareMode: true, watch: null, ws: false },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [
        marko(),
        {
          name: "after-marko",
          hotUpdate() {
            if (this.environment.name === "ssr") update.resolve();
          },
        },
      ],
    });
    try {
      fs.writeFileSync(page, "<div>before</div>");
      const { ssr } = server.environments;
      await ssr.transformRequest(url);
      const mod = await ssr.moduleGraph.getModuleByUrl(url);
      assert.ok(mod?.transformResult?.code.includes("before"));
      fs.writeFileSync(page, "<div>after</div>");
      server.watcher.emit("change", page);
      await update.promise;
      assert.ok(mod?.transformResult?.code.includes("after"));
    } finally {
      await server.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("invalidates templates after a workspace install outside the dev root", async () => {
    const workspace = fs.mkdtempSync(path.join(here, "install-"));
    const root = path.join(workspace, "app");
    const lock = path.join(workspace, "pnpm-lock.yaml");
    const installed = path.join(workspace, "node_modules/.pnpm/lock.yaml");
    fs.mkdirSync(root);
    fs.mkdirSync(path.dirname(installed), { recursive: true });
    fs.writeFileSync(path.join(root, "page.marko"), "<div/>");
    fs.writeFileSync(lock, "");
    fs.writeFileSync(installed, "");
    const server = await vite.createServer({
      root,
      configFile: false,
      logLevel: "error",
      server: { middlewareMode: true, hmr: false, ws: false },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [marko()],
    });
    try {
      const { ssr } = server.environments;
      const url = "/page.marko";
      for (const file of [lock, installed]) {
        await ssr.transformRequest(url);
        const mod = await ssr.moduleGraph.getModuleByUrl(url);
        assert.ok(mod?.transformResult);
        const changed = once(server.watcher, "change", {
          signal: AbortSignal.timeout(5000),
        });
        fs.appendFileSync(file, "# changed\n");
        const [changedFile] = await changed;
        assert.equal(path.normalize(changedFile), file);
        assert.equal(mod.transformResult, null);
      }
    } finally {
      await server.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
