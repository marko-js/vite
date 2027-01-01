import { createRequire } from "module";
import path from "path";
import { pathToFileURL } from "url";
import type * as vite from "vite";
import type { BrowserCommand } from "vitest/node";

import { normalizePath } from "./normalize-path";

declare module "vitest" {
  interface ProvidedContext {
    markoRuntimeId?: string;
  }
}

const defaultExport = "\nexport default ";

/** What `@marko/vitest/commands` gives a Browser Mode project. */
export interface VitestIntegration {
  configureServer(server: vite.ViteDevServer): void;
  commands: Record<string, BrowserCommand<any>>;
}

/** Loads `@marko/vitest`'s server half, when the project has it installed. */
export async function loadVitestIntegration(
  from: string,
): Promise<VitestIntegration | undefined> {
  let file: string;
  try {
    file = createRequire(from).resolve("@marko/vitest/commands");
  } catch {
    return;
  }
  return (await import(pathToFileURL(file).href)).createIntegration();
}

/**
 * Tells `renderHTML` which file a browser template came from. The path is part
 * of the module, so a template Vite prebundled on an earlier run still has it.
 */
export function tagTemplate(
  code: string,
  api: string,
  root: string,
  filename: string,
) {
  // The compiler exports the template before any of a Class template's own code
  // and after all of a Tags template's, so text that looks the same is skipped.
  const start =
    api === "class"
      ? code.indexOf(defaultExport)
      : code.lastIndexOf(defaultExport);
  if (start === -1) return code;
  const file = normalizePath(path.relative(root, filename));
  return `${code.slice(0, start)}\nconst _marko_tagged = ${code.slice(start + defaultExport.length)}
export default Object.defineProperty(_marko_tagged, Symbol.for("@marko/vitest"), { value: ${JSON.stringify(file)} });`;
}

// Vitest 4 names its root plugin "vitest" and nests project plugins.
export function isVitestPlugin(plugin: vite.PluginOption): boolean {
  if (Array.isArray(plugin)) return plugin.some(isVitestPlugin);
  return (
    !!plugin &&
    "name" in plugin &&
    (plugin.name === "vitest" ||
      plugin.name === "vitest:config" ||
      plugin.name === "vitest:project")
  );
}
