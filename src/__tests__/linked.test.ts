import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
    const assets = path.join(root, "dist/client/assets");
    const code = fs
      .readdirSync(assets)
      .filter((file) => file.endsWith(".js"))
      .map((file) => fs.readFileSync(path.join(assets, file), "utf8"))
      .join("\n");
    assert.ok(code.includes("explicit-side-effect"));
    assert.ok(code.includes("nested-side-effect"));
    assert.ok(!code.includes("server-only"));
  });
});
