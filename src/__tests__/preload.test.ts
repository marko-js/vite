import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

import { getPreventFOUCParts } from "../manifest-generator";
import { getRenderAssetsRuntime } from "../render-assets-runtime";

describe("development preloads", () => {
  const preload = [
    "data:text/javascript,throw new Error('first')",
    "data:text/javascript,export default 1",
    "data:text/javascript,throw new Error('second')",
  ];

  for (const [name, entry] of Object.entries({
    linked: { head: getPreventFOUCParts(preload, "page") },
    runtime: { preload },
  })) {
    it(`reports failed imports and reveals the page (${name})`, async () => {
      const runtime = getRenderAssetsRuntime({ isBuild: false }).replace(
        "import.meta.env.BASE_URL",
        '""',
      );
      const { addAssets } = await import(
        `data:text/javascript,${encodeURIComponent(runtime)}`
      );
      const globals = {} as { ___viteRenderAssets(slot: string): string };
      addAssets(globals, [entry]);
      const document = JSDOM.fragment(globals.___viteRenderAssets("head"));
      const script = document.querySelector("script")!;
      const errors: string[] = [];
      const run = new Function(
        "document",
        "reportError",
        `return (async () => { ${script.textContent} })()`,
      );
      await run(document, (error: Error) => errors.push(error.message));

      assert.deepEqual(errors, ["first", "second"]);
      assert.equal(document.querySelector("[marko-vite-preload]"), null);
    });
  }
});
