import assert from "node:assert/strict";

import marko from "../../../index";

// A fresh plugin must be able to serve styles from the previous bundle.
export async function afterDev() {
  const { createServer } = await import("vite");
  const server = await createServer({
    root: import.meta.dirname,
    logLevel: "error",
    plugins: [marko()],
    server: { middlewareMode: true, hmr: false, watch: null },
  });

  try {
    const { client } = server.environments;
    assert.ok(client.depsOptimizer?.metadata.optimized.linked);

    // The browser reused immutable optimized JS. Its CSS import arrives first.
    const style = await client.transformRequest(
      "/src/linked.marko-virtual.module.css",
    );
    assert.match(style?.code ?? "", /_tip_19tgz_1/);

    const plain = await client.transformRequest(
      "/src/linked.marko-virtual.css",
    );
    assert.match(plain?.code ?? "", /color: blue/);

    // A live import must bypass both cached stylesheets.
    const live = await client.transformRequest("/src/linked.marko");
    assert.match(
      live?.code ?? "",
      /linked\.marko\?marko-virtual=\.module\.css/,
    );
    assert.match(live?.code ?? "", /linked\.marko\?marko-virtual=\.css/);
  } finally {
    await server.close();
  }
}

// Neither editing a prebundled template nor changing tag lookup should
// leave its stylesheet waiting for a template transform.
export const hmr = [
  { changes: [["src/linked.marko", "color: red", "color: tan"]] },
  { changes: [["src/marko.json", null, "{}"]] },
  // A direct import must pick up the edit, even with the prebundle cached.
  { changes: [["src/index.js", '"linked"', '"./linked.marko"']] },
  { changes: [["src/linked.marko", "color: tan", "color: blue"]] },
  { changes: [["src/index.js", '"./linked.marko"', '"linked"']] },
  { changes: [["src/linked.marko", "color: blue", "color: green"]] },
  { changes: [["src/marko.json", "{}", "{ }"]] },
];
