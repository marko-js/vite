import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { mock } from "node:test";
import { fileURLToPath } from "node:url";

import { Compiler } from "@marko/compiler/core";

import marko from "..";
import { VirtualFiles } from "../virtual-files";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));

describe("generated modules", () => {
  let vite: typeof import("vite");
  before(async () => {
    vite = await import("vite");
  });

  it("watches workspace installs and ignores both environment outputs beside a template", async () => {
    const workspace = fs.mkdtempSync(path.join(fixtures, "watch-output-"));
    const root = path.join(workspace, "app");
    fs.mkdirSync(root);
    const lock = path.join(workspace, "pnpm-lock.yaml");
    fs.writeFileSync(lock, "");
    const page = path.join(root, "page.marko");
    fs.writeFileSync(page, "<div>before</div>");
    fs.mkdirSync(path.join(root, "server"));
    try {
      const watcher = (await vite.build({
        configFile: false,
        root,
        logLevel: "silent",
        plugins: [marko()],
        environments: { ssr: { build: { outDir: "server" } } },
        build: {
          outDir: "out",
          watch: { exclude: ["**/ignored/**"] },
          minify: false,
          rolldownOptions: {
            input: page,
            external: (id) => id.includes("marko/"),
          },
        },
      })) as import("vite").Rolldown.RolldownWatcher;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await new Promise<void>((resolve, reject) => {
          let count = 0;
          watcher.on("event", (event) => {
            if (event.code === "ERROR") reject(event.error);
            if (event.code !== "BUNDLE_END") return;
            event.result.close();
            if (++count === 1) {
              timer = setTimeout(
                () => fs.writeFileSync(page, "<div>after</div>"),
                200,
              );
            } else if (count === 2) {
              if (!fs.readFileSync(page, "utf8").includes("after")) {
                reject(new Error("Rebuilt before source change"));
              } else {
                timer = setTimeout(
                  () => fs.appendFileSync(lock, "# install\n"),
                  200,
                );
              }
            } else if (count === 3) {
              if (!fs.readFileSync(lock, "utf8")) {
                reject(new Error("Rebuilt before install"));
              } else {
                fs.writeFileSync(
                  path.join(root, "server/page.js"),
                  "export {}",
                );
                timer = setTimeout(resolve, 500);
              }
            } else reject(new Error("Rebuilt on output"));
          });
        });
      } finally {
        clearTimeout(timer);
        await watcher.close();
      }
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("refreshes a style requested before the template after an edit", async () => {
    const root = path.join(fixtures, "browser-basic");
    const template = "/src/template.marko";
    const style = template + "?marko-virtual=.css&direct";
    let color = "red";
    const server = await vite.createServer({
      root,
      server: { middlewareMode: true, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [
        {
          name: "overlay",
          enforce: "pre",
          transform(_, id) {
            if (id.endsWith(template))
              return color
                ? `style { div { color: ${color} } }\n<div/>`
                : "<div/>";
          },
        },
        marko(),
      ],
    });
    try {
      const client = server.environments.client;
      await client.transformRequest(template);
      assert.match((await client.transformRequest(style))!.code, /color: red/);
      color = "blue";
      await client.pluginContainer.watchChange(path.join(root, template), {
        event: "update",
      });
      assert.match((await client.transformRequest(style))!.code, /color: blue/);
      color = "";
      await client.pluginContainer.watchChange(path.join(root, template), {
        event: "update",
      });
      assert.equal((await client.transformRequest(style))!.code.trim(), "");
    } finally {
      await server.close();
    }
  });

  it("serves an optimizer's external style before any transform on restart", async () => {
    const server = await vite.createServer({
      root: path.join(fixtures, "browser-marko-dep-style"),
      server: { middlewareMode: true, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [marko()],
    });
    try {
      const result = await server.environments.client.transformRequest(
        "/node_modules/test-package/components/styled-component.marko?marko-virtual=.css&direct",
      );
      assert.match(result!.code, /rgb\(1, 2, 3\)/);
    } finally {
      await server.close();
    }
  });

  it("shares one compiler across app environments", async () => {
    const root = fs.mkdtempSync(path.join(fixtures, "../ids-"));
    const compile = mock.method(Compiler.prototype, "compile");
    const debug = process.env.MARKO_DEBUG;
    try {
      process.env.MARKO_DEBUG = "false";
      const entry = path.join(root, "index.js");
      fs.writeFileSync(entry, 'export { default } from "./page.marko";');
      fs.writeFileSync(
        path.join(root, "page.marko"),
        "<let/count=0/>\n<button onClick(){count++}>${count}</button>",
      );
      const ids: string[] = [];
      const builder = await vite.createBuilder({
        root,
        configFile: false,
        logLevel: "error",
        plugins: [
          marko(),
          {
            name: "inspect-ids",
            enforce: "post",
            transform(code, id) {
              if (id.endsWith("/page.marko")) {
                ids.push(/_template\("([^"]+)"/.exec(code)![1]);
              }
            },
          },
        ],
        environments: { ssr: { build: { ssr: entry } } },
        build: { minify: false, emptyOutDir: false },
      });
      await builder.buildApp();
      assert.equal(ids.length, 2);
      assert.equal(ids[0], ids[1]);
      assert.equal(ids[0].length, 1);
      assert.equal(
        new Set(compile.mock.calls.map((call) => call.this)).size,
        1,
      );
    } finally {
      compile.mock.restore();
      if (debug === undefined) delete process.env.MARKO_DEBUG;
      else process.env.MARKO_DEBUG = debug;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps split component registration in a linked mixed page", async () => {
    const root = fs.mkdtempSync(path.join(fixtures, "../mixed-"));
    const debug = process.env.MARKO_DEBUG;
    try {
      process.env.MARKO_DEBUG = "false";
      fs.mkdirSync(path.join(root, "components"));
      fs.writeFileSync(
        path.join(root, "index.js"),
        'export { default } from "./page.marko";',
      );
      fs.writeFileSync(
        path.join(root, "page.marko"),
        "<const/n=1/>\n<p>${n}</p>\n<split-button/>",
      );
      fs.writeFileSync(
        path.join(root, "components/split-button.marko"),
        `<button onClick("go")>Click</button>`,
      );
      fs.writeFileSync(
        path.join(root, "components/split-button.component-browser.js"),
        'export default { go() { console.log("kept-split-handler"); } };',
      );
      let code = "";
      const builder = await vite.createBuilder({
        root,
        logLevel: "error",
        plugins: [
          marko(),
          {
            name: "inspect-client",
            generateBundle(_, bundle) {
              if (this.environment.name === "client")
                for (const item of Object.values(bundle)) {
                  if (item.type === "chunk") code += item.code;
                }
            },
          },
        ],
        build: { minify: false, emptyOutDir: false },
        environments: { ssr: { build: { ssr: path.join(root, "index.js") } } },
      });
      await builder.buildApp();
      assert.ok(code.includes("kept-split-handler"));
      assert.ok(/\.register\)?\([^;]*kept-split-handler/.test(code));
    } finally {
      if (debug === undefined) delete process.env.MARKO_DEBUG;
      else process.env.MARKO_DEBUG = debug;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps shared files until the last producer drops them", () => {
    const files = new VirtualFiles();
    const file = { id: "shared", code: "style", map: null };
    files.publish("a", [file]);
    files.publish("b", [file]);
    files.invalidate("a");
    files.publish("b", [{ ...file, code: "new" }]);
    assert.equal(files.get(file.id)?.code, "new");
    files.publish("a", []);
    assert.equal(files.get(file.id)?.code, "new");
    files.publish("b", []);
    assert.equal(files.get(file.id), undefined);
  });
});
