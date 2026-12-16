import assert from "assert";
import { EventEmitter, once } from "events";
import fs from "fs";
import path from "path";
import { createVitest, type Vitest } from "vitest/node";

import marko from "..";

declare module "vitest" {
  interface ProvidedContext {
    expected: string;
  }
}

describe("Vitest watch mode", function () {
  this.timeout(60000);
  let root: string;
  let child: string;
  let runner: Vitest | undefined;
  const events = new EventEmitter();

  beforeEach(() => {
    // Keep the copy under the package so it resolves the same Marko runtime.
    root = fs.mkdtempSync(path.join(import.meta.dirname, "../../watch-"));
    child = path.join(root, "tags/child.marko");
    fs.cpSync(path.join(import.meta.dirname, "watch"), root, {
      recursive: true,
    });
  });

  afterEach(async () => {
    await runner?.close();
    runner = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function start({
    ownServer = false,
    file = "parent.test.js",
    expected = "Anative",
  } = {}) {
    const project = {
      plugins: [marko()],
      test: { environment: "jsdom", css: true },
    };
    runner = await createVitest(
      {
        root,
        config: false,
        watch: true,
        fsModuleCache: true,
        reporters: [
          {
            onWatcherStart() {
              events.emit("ready");
            },
          },
        ],
      },
      ownServer ? { test: { projects: [project] } } : project,
    );
    runner.projects[0].provide("expected", expected);
    await runner.start([file]);
    return runner.state.getTestModules()[0];
  }

  async function change(expected: string, edit: () => void) {
    runner!.projects[0].provide("expected", expected);
    const ready = once(events, "ready", { signal: AbortSignal.timeout(15000) });
    edit();
    await ready;
    const [mod] = runner!.state.getTestModules();
    assert.equal(
      mod.state(),
      "passed",
      `Expected the parent to render ${expected}`,
    );
  }

  for (const ownServer of [false, true]) {
    it(`recompiles parents on the ${ownServer ? "project" : "root"} server`, async () => {
      const aside = path.join(root, "tags/aside.marko");
      const taglib = path.join(root, "marko.json");
      fs.writeFileSync(taglib, "{}");
      fs.writeFileSync(path.join(root, "other.marko"), "<p>other</p>\n");
      assert.equal((await start({ ownServer })).state(), "passed");
      await change("ABnative", () =>
        fs.writeFileSync(child, "<p>${input.name}${input.extra}</p>\n"),
      );
      await change("ABcustom", () =>
        fs.writeFileSync(aside, "<p>custom</p>\n"),
      );
      await change("ABnative", () => fs.unlinkSync(aside));
      await change("ABother", () =>
        fs.writeFileSync(
          taglib,
          JSON.stringify({ "<aside>": { template: "./other.marko" } }),
        ),
      );
    });
  }

  it("refreshes extracted CSS when only a style changes", async () => {
    const style = (color: string) =>
      fs.writeFileSync(
        child,
        `<p>\${input.name}</p>\n<style>p { color: ${color} }</style>\n`,
      );
    style("red");
    const mod = await start({
      file: "style.test.js",
      expected: "rgb(255, 0, 0)",
    });
    assert.equal(mod.state(), "passed");
    await change("rgb(0, 0, 255)", () => style("blue"));
  });

  it("resolves shorthand imports again after a closer tag appears", async () => {
    const file = "import.test.js";
    const tags = path.join(root, "nested/tags");
    fs.mkdirSync(tags);
    const nearer = path.join(tags, "child.marko");
    assert.equal((await start({ file, expected: "outer" })).state(), "passed");
    await change("inner", () => fs.writeFileSync(nearer, "<p>inner</p>\n"));

    // The importing JS file is unchanged across runs.
    await runner!.close();
    assert.equal((await start({ file, expected: "inner" })).state(), "passed");
    await change("outer", () => fs.unlinkSync(nearer));
  });

  for (const problem of ["missing", "invalid"]) {
    it(`recovers when a child was ${problem} on the first compile`, async () => {
      if (problem === "missing") fs.unlinkSync(child);
      else fs.writeFileSync(child, "<p>\n");
      assert.equal((await start()).state(), "failed");
      await change("ABnative", () =>
        fs.writeFileSync(child, "<p>${input.name}${input.extra}</p>\n"),
      );
    });
  }
});
