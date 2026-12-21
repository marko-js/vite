import type { Lookup, Project } from "@marko/compiler/project";
import fs from "fs";
import { createParser, TagType } from "htmljs-parser";
import path from "path";

import { normalizePath } from "./normalize-path";

const nmsReg = /[\\/]node_modules[\\/]/;
export function createScanner(project: Project) {
  const cache = new Map<string, ReturnType<typeof scanFile>>();
  return {
    invalidate(filename: string) {
      cache.delete(filename);
    },
    scan(filename: string, code: string) {
      const entry = project.lookup(path.dirname(filename));
      const result = new Set([filename]);
      let imports = "";
      // The set grows as we walk it, visiting each installed template once even in a cycle.
      for (const file of result) {
        const lookup =
          file === filename ? entry : project.lookup(path.dirname(file));
        let cached = cache.get(file);
        if (cached?.lookup !== lookup) {
          try {
            cached = scanFile(
              lookup,
              file === filename ? code : fs.readFileSync(file, "utf8"),
            );
          } catch {
            continue;
          }
          cache.set(file, cached);
        }
        for (const [dep, name] of cached.deps) {
          if (!result.has(dep)) {
            result.add(dep);
            // All imports are emitted from the entry. A nested tag can be
            // private to its package or shadowed by a different tag there.
            const request =
              lookup === entry || entry.get(name)?.template === dep
                ? entry.importFor(filename, name)
                : normalizePath(dep);
            imports += `\nimport ${JSON.stringify(request)};`;
          }
        }
      }
      return imports;
    },
  };
}

function scanFile(lookup: Lookup, code: string) {
  const deps = new Map<string, string>();
  const parser = createParser({
    onError() {
      // ignore
    },
    onOpenTagName(range) {
      if (range.expressions.length) return TagType.html;
      const name = parser.read(range);
      const tagDef = lookup.get(name);
      const parseOptions = tagDef?.parseOptions;

      if (parseOptions) {
        if (parseOptions.statement) {
          return TagType.statement;
        }

        if (parseOptions.openTagOnly) {
          return TagType.void;
        }

        if (parseOptions.text) {
          return TagType.text;
        }
      }

      const template = tagDef?.template;
      if (template && nmsReg.test(template) && template.endsWith(".marko"))
        deps.set(template, name);

      return TagType.html;
    },
  });

  parser.parse(code);
  return { lookup, deps };
}
