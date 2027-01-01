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

  it("recognizes Vitest in a custom mode", async () => {
    const debug = process.env.MARKO_DEBUG;
    const scansTemplates = async (mode: string, plugin?: vite.PluginOption) => {
      const config = await vite.resolveConfig(
        {
          root: path.join(FIXTURES, "dom-environments"),
          configFile: false,
          logLevel: "silent",
          mode,
          plugins: [markoPlugin(), plugin],
        },
        "serve",
      );
      return !!config.environments.client.optimizeDeps.entries;
    };
    try {
      assert.ok(await scansTemplates("staging"));
      assert.ok(!(await scansTemplates("test")));
      for (const name of ["vitest", "vitest:config", "vitest:project"]) {
        assert.ok(!(await scansTemplates("staging", [{ name }])), name);
      }
    } finally {
      if (debug === undefined) delete process.env.MARKO_DEBUG;
      else process.env.MARKO_DEBUG = debug;
    }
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
