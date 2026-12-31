import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

import { getDevLoadAssetsManifest, getLinkAssetsRuntime } from "../link-assets";
import { getPreventFOUCParts } from "../manifest-generator";

describe("development preloads", () => {
  const preload = [
    "data:text/javascript,throw new Error('first')",
    "data:text/javascript,export default 1",
    "data:text/javascript,throw new Error('second')",
  ];

  for (const [name, entry] of Object.entries({
    linked: { block: getPreventFOUCParts(preload, "page") },
    lazy: getDevLoadAssetsManifest(preload[0]),
  })) {
    it(`reports failed imports and reveals the page (${name})`, async () => {
      const runtime = getLinkAssetsRuntime({ isBuild: false }).replace(
        "import.meta.env.BASE_URL",
        '""',
      );
      const { register, flush } = await import(
        `data:text/javascript,${encodeURIComponent(runtime)}`
      );
      register("page", entry);
      const document = JSDOM.fragment(flush({}, "block", "page"));
      const script = document.querySelector("script")!;
      // WebKit can hold an inline module until a streamed page ends.
      assert.equal(script.type, "");
      const errors: string[] = [];
      const run = new Function(
        "document",
        "reportError",
        `return ${script.textContent}`,
      );
      await run(document, (error: Error) => errors.push(error.message));

      assert.deepEqual(
        errors,
        name === "linked" ? ["first", "second"] : ["first"],
      );
      assert.equal(document.querySelector("[marko-vite-preload]"), null);
    });
  }
});
