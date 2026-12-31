import {
  type Compiler,
  type CompileResult,
  resolveVirtualFile,
  type VirtualFile,
} from "@marko/compiler/core";
import fs from "fs";
import path from "path";
import type { DepOptimizationMetadata, Rolldown } from "vite";

import { normalizePath } from "./normalize-path";
import { resolveTag } from "./resolve";

const virtualFileReg = /\?marko-virtual=/;
const nodeModulesReg = /[\\/]node_modules[\\/]/;

type Files = Map<string, VirtualFile>;
const virtualManifest = "marko-virtual.json";

export default function createOptimizer(
  compiler: Compiler,
  output: "html" | "dom",
  getMetadata: () => DepOptimizationMetadata | undefined,
  scan: (filename: string, code: string) => string,
  onCompiled: (result: CompileResult) => void,
  instrument?: (compiled: CompileResult, id: string) => string,
) {
  const virtualFiles: Files = new Map();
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

  const plugins: Rolldown.Plugin[] = [
    {
      name: "marko:virtual",
      resolveId: {
        filter: { id: virtualFileReg },
        handler(source, importer) {
          const virtual = resolveVirtualFile(source, importer);
          if (!virtual) return null;
          const id = optimizerId(virtual.id);
          return virtualFileReg.test(id) ? id : { id, external: "absolute" };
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
        filter: { id: virtualFileReg },
        handler(id) {
          const virtual = resolveVirtualFile(id);
          if (!virtual) return;
          const file = virtualFiles.get(normalizePath(virtual.id));
          if (!file) this.error(`@marko/vite: missing generated file ${id}`);
          return {
            code: file.code,
            map: file.map,
            moduleType: path
              .extname(virtual.filename)
              .slice(1) as Rolldown.ModuleType,
          };
        },
      },
    },
    {
      name: "marko",
      resolveId: {
        filter: { id: /^<([^>]+)>$/ },
        handler(source, importer) {
          const tagFile =
            importer &&
            resolveTag(
              compiler.project.lookup(path.dirname(importer)),
              source.slice(1, -1),
            );
          if (tagFile) {
            return { id: tagFile };
          }
        },
      },
      load: {
        filter: { id: /\.marko$/ },
        async handler(id) {
          const code = await this.fs.readFile(id, { encoding: "utf8" });
          // Prebundled, so without the hot-reload runtime.
          const compiled = await compiler.compile(id, {
            source: code,
            output,
            hot: false,
          });
          for (const file of compiled.files) {
            virtualFiles.set(optimizerId(file.id), file);
          }
          onCompiled(compiled);
          const js = instrument?.(compiled, id) ?? compiled.code;
          return {
            code: nodeModulesReg.test(id) ? js : js + scan(id, code),
            map: compiled.map,
            moduleType: "js",
          };
        },
      },
    },
  ];
  return { plugins, getFiles };
}

// Optimized JS keeps its own styles even if the template is also compiled live.
// Distinct paths keep the CSS module names tied to the bundle that imported them.
function optimizerId(file: string) {
  const id = normalizePath(file);
  return /\.(?:[cm]?[jt]s|json)$/i.test(id)
    ? id
    : id.replace("?marko-virtual=", "-virtual");
}
