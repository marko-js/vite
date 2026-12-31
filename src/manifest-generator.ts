import type { Element, Node } from "domhandler";
import { ElementType, parseDocument } from "htmlparser2";

import serialize, { InjectType } from "./serializer";

type SerializedOrNull = null | ReturnType<typeof serialize>;

export interface LinkAssetsDocManifest {
  block: SerializedOrNull;
  defer: SerializedOrNull;
}

/**
 * Builds the manifest entry the `linkAssets` runtime flushes for an asset id
 * from the html document Vite generated for its entry, with its assets
 * grouped by whether they should be render blocking instead of by document
 * position. Only assets that could cause FOUC (or worse) when delayed are
 * blocking — stylesheets and render
 * blocking scripts are written inline with the html that uses them, while
 * everything else (preloads, async/module scripts) can be injected after
 * the fact (e.g. on a visibility trigger).
 *
 * In dev css is loaded through js modules, so nothing is safe to defer:
 * passing `preventFOUC` (a unique id for the assets being flushed) puts all
 * assets in the render blocking group and prepends parts that hide the page
 * until the document's scripts have been imported. The id scopes the
 * cleanup so independently flushed groups (the page and each lazily loaded
 * template) unhide on their own schedule.
 */
export function generateLinkAssetsManifest(
  basePath: string,
  rawHtml: string,
  preventFOUC?: string,
): LinkAssetsDocManifest {
  const htmlChildren =
    parseDocument(rawHtml).childNodes.find(isElement)!.childNodes;
  const preload: string[] = [];
  const block: Node[] = [];
  const defer: Node[] = [];

  for (const parent of htmlChildren) {
    if (
      isElement(parent) &&
      (parent.tagName === "head" || parent.tagName === "body")
    ) {
      for (const node of parent.childNodes) {
        (preventFOUC || isBlockingNode(node) ? block : defer).push(node);
      }
    }
  }

  let blockParts = serialize(basePath, block, preload);
  const deferParts = serialize(basePath, defer, preload);

  if (preventFOUC && preload.length) {
    blockParts = getPreventFOUCParts(preload, preventFOUC).concat(blockParts);
  }

  return {
    block: blockParts.length ? blockParts : null,
    defer: deferParts.length ? deferParts : null,
  };
}

export function getPreventFOUCParts(preload: string[], scopeId: string) {
  const scope = scopeId.replace(/[^a-z0-9_.:-]+/gi, "_");
  const parts: (string | InjectType)[] = [
    `<style marko-vite-preload="${scope}"`,
    InjectType.AssetAttrs,
    `>html{visibility:hidden !important}</style><script marko-vite-preload="${scope}"`,
    InjectType.AssetAttrs,
    // Wait for all styles, but surface client entry failures before revealing the page.
    // A classic script: WebKit can hold an inline module until a streamed page ends.
    ">Promise.allSettled([",
  ];

  let sep = "";
  for (const id of preload) {
    parts.push(
      `${sep}import("`,
      InjectType.PublicPath,
      `${JSON.stringify(id).slice(1, -1)}")`,
    );
    sep = ",";
  }

  parts.push(
    `]).then(results=>{for(const r of results)if(r.status==='rejected')reportError(r.reason);document.querySelectorAll('[marko-vite-preload="${scope}"]').forEach(el=>el.remove())})</script>`,
  );
  return parts;
}

function isBlockingNode(node: Node): boolean {
  if (!isElement(node)) return false;
  switch (node.tagName) {
    case "style":
      return true;
    case "link":
      return node.attribs.rel === "stylesheet";
    case "script": {
      // Scripts are render blocking unless async or deferred (module
      // scripts are implicitly deferred).
      const { attribs } = node;
      return (
        "blocking" in attribs ||
        !("async" in attribs || "defer" in attribs || attribs.type === "module")
      );
    }
    default:
      return false;
  }
}

export function generateInputDoc(entry: string) {
  return `<!DOCTYPE html><html><head></head><body><script async type="module" src=${JSON.stringify(
    entry,
  )}></script></body></html>`;
}

function isElement(node: Node): node is Element {
  return node.type === ElementType.Tag;
}
