import assert from "assert";
import { execFile } from "child_process";
import fs from "fs";
import { createRequire } from "module";
import path from "path";
import url from "url";
import { promisify } from "util";
import * as vite from "vite";

import markoPlugin from "..";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const FIXTURES = path.join(__dirname, "vitest-fixtures");
const vitestBin = path.join(
  path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
  "vitest.mjs",
);
const execFileAsync = promisify(execFile);

// Each fixture is a Vitest project whose own tests must pass. Vitest runs in a
// child process, since this plugin and the compiler keep module-level state.
describe("vitest", () => {
  describe("dom-environments", () => {
    for (const args of [
      [],
      ["--sharedViteServer=false"],
      ["--mode", "staging"],
    ]) {
      it(["vitest run", ...args].join(" "), async () => {
        await vitest("dom-environments", args);
      }).timeout(60000);
    }
  });

  it("class-components", async () => {
    await vitest("dom-environments", ["--config", "standalone.config.ts"]);
  }).timeout(60000);

  it("recompiles a benchmark's templates when a child tag changes", async () => {
    const root = fs.mkdtempSync(path.join(__dirname, "bench-"));
    const write = (file: string, content: string) =>
      fs.writeFileSync(path.join(root, file), content);
    try {
      fs.mkdirSync(path.join(root, "tags"));
      write(
        "vitest.config.ts",
        `import marko from "../../index";
        export default { plugins: [marko()], test: { fsModuleCachePath: "cache" } };`,
      );
      write("parent.marko", '<child name="A" extra="B"/>');
      for (const [child, html] of [
        ["<p>${input.name}</p>", "<p>A</p>"],
        ["<p>${input.name}${input.extra}</p>", "<p>AB</p>"],
      ]) {
        write("tags/child.marko", child);
        write(
          "parent.bench.ts",
          `import { expect, test } from "vitest";
          import Parent from "./parent.marko";
          test("renders", async () => {
            expect(String(await Parent.render({}))).toBe("${html}");
          });`,
        );
        await vitest(root, [], "bench");
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }).timeout(60000);

  it("keeps @marko/vitest out of the client's pre-bundling in test mode", async () => {
    const debug = process.env.MARKO_DEBUG;
    const resolve = (mode: string, plugin?: vite.PluginOption) =>
      vite.resolveConfig(
        {
          root: path.join(FIXTURES, "dom-environments"),
          configFile: false,
          logLevel: "silent",
          mode,
          plugins: [markoPlugin(), plugin],
        },
        "serve",
      );
    const excludes = (config: vite.ResolvedConfig, env: string) =>
      config.environments[env].optimizeDeps.exclude?.includes("@marko/vitest");
    try {
      const test = await resolve("test");
      assert.ok(excludes(test, "client"));
      assert.ok(!excludes(test, "ssr"));
      assert.ok(!excludes(await resolve("development"), "client"));
      for (const name of ["vitest", "vitest:project"]) {
        const project = await resolve("staging", [{ name }]);
        assert.ok(excludes(project, "client"));
      }
    } finally {
      if (debug === undefined) delete process.env.MARKO_DEBUG;
      else process.env.MARKO_DEBUG = debug;
    }
  });

  it("resolves a template's virtual CSS by its browser URL in the server runner", async () => {
    const fixture = path.join(FIXTURES, "dom-environments");
    const server = await vite.createServer({
      root: fixture,
      configFile: false,
      mode: "test",
      logLevel: "error",
      server: { middlewareMode: true, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true },
      plugins: [markoPlugin()],
    });
    try {
      await server.environments.client.transformRequest("/styled.marko");
      const css = await server.environments.ssr.pluginContainer.resolveId(
        "/styled.marko?marko-virtual=.css",
      );
      assert.equal(
        css?.id,
        vite.normalizePath(path.join(fixture, "styled.marko")) +
          "?marko-virtual=.css",
      );
    } finally {
      await server.close();
    }
  }).timeout(60000);

  describe("@marko/vitest", () => {
    let root: string;
    beforeEach(() => {
      root = fs.mkdtempSync(path.join(__dirname, "browser-"));
      const write = (file: string, content: string) => {
        file = path.join(root, "node_modules", file);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
      };
      write(
        "@marko/vitest/package.json",
        '{"type":"module","exports":{"./commands":"./commands.js"}}',
      );
      write(
        "@marko/vitest/commands.js",
        `export const createIntegration = () => ({
          configureServer() {},
          commands: { renderMarko: "package" },
        });`,
      );
      write(
        "button/package.json",
        '{"name":"button","version":"1.0.0","exports":"./button.marko"}',
      );
      write("button/button.marko", "<let/n=0>\n<button onClick(){n++}>${n}</>");
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    const options = (enabled: boolean): vite.InlineConfig => ({
      root,
      configFile: false,
      logLevel: "error",
      mode: "test",
      server: { middlewareMode: true, watch: null, ws: false },
      optimizeDeps: { noDiscovery: true, include: ["button"] },
      plugins: [markoPlugin(), { name: "vitest" }],
      test: {
        browser: { enabled, commands: { own: "project" as any } },
      },
    });

    it("registers its commands for browser projects only", async () => {
      for (const enabled of [true, false]) {
        const { test } = await vite.resolveConfig(options(enabled), "serve");
        assert.deepEqual(test!.browser!.commands, {
          ...(enabled && { renderMarko: "package" }),
          own: "project",
        });
      }
    });

    it("keeps the ssr externals of browser projects", async () => {
      for (const enabled of [true, false]) {
        const { environments } = await vite.resolveConfig(
          {
            ...options(enabled),
            plugins: [
              {
                name: "vitest",
                configEnvironment: {
                  order: "post",
                  handler(_, config) {
                    config.resolve!.noExternal = true;
                  },
                },
              },
              markoPlugin(),
              {
                name: "other",
                configEnvironment: () => ({
                  resolve: { noExternal: ["button"] },
                }),
              },
            ],
          },
          "serve",
        );
        assert.deepEqual(
          environments.ssr.resolve.noExternal,
          enabled ? [/\.marko$/, "button"] : true,
        );
      }
    });

    it("keeps a prebundled template's file across cold and warm starts", async () => {
      for (const start of ["cold", "warm"]) {
        const server = await vite.createServer(options(true));
        try {
          const optimizer = server.environments.client.depsOptimizer!;
          await optimizer.init();
          const dep = optimizer.metadata.optimized.button;
          await dep.processing;
          assert.match(
            fs.readFileSync(dep.file, "utf8"),
            /value: "node_modules\/button\/button\.marko"/,
            start,
          );
        } finally {
          await server.close();
        }
      }
    }).timeout(60000);
  });
});

async function vitest(fixture: string, args: string[], command = "run") {
  await execFileAsync(
    process.execPath,
    [vitestBin, command, "--no-color", ...args],
    {
      cwd: path.resolve(FIXTURES, fixture),
      env: { ...process.env, CI: "true" },
    },
  ).catch((err) => assert.fail(`${err.stdout}${err.stderr}`));
}
