import * as compiler from "@marko/compiler";
import fs from "fs";
import path from "path";
import type { DepOptimizationMetadata, Rolldown } from "vite";

import { scan } from "./scan";

export interface VirtualFile {
  code: string;
  map?: any;
}

type Files = Map<string, VirtualFile>;
const virtualManifest = "marko-virtual.json";
export const virtualPrefix = "virtual:marko:";
const nodeModulesReg = /[\\/]node_modules[\\/]/;

export default function createOptimizer(
  config: compiler.Config,
  virtualFiles: Files,
  getMetadata: () => DepOptimizationMetadata | undefined,
  warmup?: compiler.Config,
) {
  const published = new WeakMap<DepOptimizationMetadata, Promise<Files>>();
  let pending: { previous: DepOptimizationMetadata; files: Files } | undefined;

  function getFiles() {
    const metadata = getMetadata();
    if (!metadata) return;
    // Vite can discard an optimization. Its metadata changes only when
    // it publishes the new directory, so keep serving the last bundle until then.
    if (pending && pending.previous !== metadata) {
      published.set(metadata, Promise.resolve(pending.files));
      pending = undefined;
    }

    let files = published.get(metadata);
    if (!files) {
      // A warm browser can request CSS before any template compiles.
      // Read the manifest next to Vite's optimized dependencies once.
      const dep = metadata.depInfoList[0];
      if (!dep) return;
      files = fs.promises
        .readFile(path.join(path.dirname(dep.file), virtualManifest), "utf8")
        .then(
          (contents) => new Map<string, VirtualFile>(JSON.parse(contents)),
          () => new Map<string, VirtualFile>(),
        );
      published.set(metadata, files);
    }
    return files;
  }

  const baseConfig = {
    ...config,
    cache: new Map(),
  } satisfies compiler.Config;
  const plugins: Rolldown.Plugin[] = [
    {
      name: "marko:virtual",
      resolveId: {
        filter: { id: /^virtual:marko:/ },
        handler(source) {
          const id = source.slice(virtualPrefix.length);
          if (!virtualFiles.has(id)) return null;
          return /\.(?:[cm]?[jt]s|json)$/i.test(id)
            ? id
            : { id, external: "absolute" };
        },
      },
      // Scans and export probes also compile templates. Only persist the
      // assets actually referenced by the optimized JS that Vite writes.
      generateBundle(_, bundle, isWrite) {
        if (!isWrite) return;
        const files = new Map<string, VirtualFile>();
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== "chunk") continue;
          for (const id of chunk.imports) {
            const file = virtualFiles.get(id);
            if (file) files.set(id, file);
          }
        }
        if (files.size) {
          // Vite publishes the whole optimizer directory together.
          this.emitFile({
            type: "asset",
            fileName: virtualManifest,
            source: JSON.stringify([...files]),
          });
        }
        const previous = getMetadata();
        if (previous) pending = { previous, files };
      },
      load: {
        filter: { id: /\.marko-virtual\./ },
        handler(id) {
          const file = virtualFiles.get(id);
          return (
            file && {
              ...file,
              moduleType: path.extname(id).slice(1) as Rolldown.ModuleType,
            }
          );
        },
      },
    },
    {
      name: "marko",
      resolveId: {
        filter: { id: /^<([^>]+)>$/ },
        handler(source, importer) {
          const tagName = importer && source.slice(1, -1);
          if (tagName) {
            const tagDef = compiler.taglib
              .buildLookup(path.dirname(importer))
              .getTag(tagName);
            const tagFile = tagDef && (tagDef.template || tagDef.renderer);
            if (tagFile) {
              return { id: tagFile };
            }
          }
        },
      },
      load: {
        filter: { id: /\.marko$/ },
        async handler(id) {
          const code = await this.fs.readFile(id, { encoding: "utf8" });
          const dependency = nodeModulesReg.test(id);
          // Warm the live analysis cache with application templates from
          // discovery. Installed packages stay in the optimizer's cache.
          const compiled = await compiler.compile(
            code,
            id,
            (!dependency && optimizer.warmup) || baseConfig,
          );
          return {
            code: dependency ? compiled.code : compiled.code + scan(id, code),
            map: compiled.map,
            moduleType: "js",
          };
        },
      },
    },
  ];
  const optimizer = { plugins, config: baseConfig, getFiles, warmup };
  return optimizer;
}
