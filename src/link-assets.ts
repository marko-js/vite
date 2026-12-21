import { getPreventFOUCParts } from "./manifest-generator";

/**
 * The `linkAssets` module a linked build gives the Marko compiler (the
 * `linkAssets` option and `server`/`load` entries of `@marko/compiler/core`).
 *
 * The compiler orchestrates a page's assets: it generates the server entry
 * wrapper (`withPageAssets`), flushes assets before `</head>`, and reports
 * page/lazy-load entry points in a compile's `entries`. This plugin only
 * provides the module it flushes them with (the `flush` implementation below)
 * and maps asset ids to the assets Vite built or serves (see
 * `manifest-generator`).
 */

export const linkAssetsRuntimeId = "\0marko-link-assets.mjs";

/**
 * Builds the code injected into a compiled module to register the dev asset
 * manifest entry for an asset id with the runtime module below (page entries
 * register their document manifest, lazily loaded templates register their
 * dev load entry script tag). Since the registration runs at module scope in
 * the SSR environment itself, it works regardless of where that environment
 * runs and always executes before a render can flush assets. `entry` is a
 * code expression.
 */
export function getRegisterAssetsCode(assetId: string, entry: string): string {
  return `\nimport { register as __marko_vite_register__ } from ${JSON.stringify(
    linkAssetsRuntimeId,
  )};\n__marko_vite_register__(${JSON.stringify(assetId)}, ${entry});`;
}

/**
 * Builds the manifest entry for a lazily loaded (`import ... with { load }`)
 * asset in dev. In dev css is loaded through the entry's js module, so the
 * assets are all render blocking: the page is hidden until the dev server
 * module for the load entry has been imported (which applies its css and
 * signals hydration readiness). `url` must be relative to the base path (no
 * leading slash).
 */
export function getDevLoadAssetsManifest(url: string) {
  return { block: getPreventFOUCParts([url], url) };
}

export function getLinkAssetsRuntime(opts: {
  isBuild: boolean;
  runtimeId?: string;
  basePathVar?: string;
}): string {
  return `${
    opts.basePathVar && opts.isBuild
      ? `const base = globalThis.${opts.basePathVar};
if (typeof base !== "string") throw new Error("${opts.basePathVar} must be defined when using basePathVar.");
if (!base.endsWith("/")) throw new Error("${opts.basePathVar} must end with a '/' when using basePathVar.");`
      : "const base = import.meta.env.BASE_URL;"
  }
const registered = {};

export function register(assetId, entry) {
  registered[assetId] = entry;
}

export function flush(g, type, assetId) {
  let html = "";

  if (!g.___viteSeenIds) {
    g.___viteSeenIds = new Set();
    g.___viteInjectAttrs = g.cspNonce
      ? \` nonce="\${g.cspNonce.replace(/"/g, "&#39;")}"\`
      : "";
    ${
      opts.basePathVar
        ? `html += \`<script\${g.___viteInjectAttrs}>${
            opts.runtimeId ? `$mbp_${opts.runtimeId}` : "$mbp"
          }=\${JSON.stringify(base)}</script>\`;`
        : ""
    }
  }

  const entry = ${
    opts.isBuild
      ? `typeof __MARKO_MANIFEST__ === "undefined"
    ? undefined
    : __MARKO_MANIFEST__[assetId]`
      : `registered[assetId]`
  };
  if (entry) {
    html += renderParts(g, type === "block" ? entry.block : entry.defer);
  }

  return html;
}

function renderParts(g, parts) {
  let html = "";

  if (parts) {
    const seenIds = g.___viteSeenIds;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      switch (part) {
        case 0: /** InjectType.AssetAttrs */
          html += g.___viteInjectAttrs;
          break;
        case 1: /** InjectType.PublicPath */
          html += base;
          break;
        case 2: /** InjectType.Dedupe */ {
          const id = parts[++i];
          const skipParts = parts[++i];
          if (seenIds.has(id)) {
            i += skipParts;
          } else {
            seenIds.add(id);
          }
          break;
        }
        default:
          html += part;
          break;
      }
    }
  }

  return html;
}
`;
}
