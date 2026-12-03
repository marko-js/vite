import * as compiler from "@marko/compiler";
import anyMatch from "anymatch";
import crypto from "crypto";
import glob from "fast-glob";
import fs from "fs";
import path from "path";
import { relativeImportPath } from "relative-import-path";
import type * as vite from "vite";
import type {} from "vitest/config";

import cjsInteropTranslate, {
  cjsInteropHelpersCode,
  cjsInteropHelpersId,
} from "./cjs-interop-translate";
import transformCjsToEsm from "./cjs-to-esm";
import { toBundlerError } from "./compile-error";
import globImportTransformer from "./glob-import-transform";
import {
  getDevLoadAssetsManifest,
  getLinkAssetsRuntime,
  getRegisterAssetsCode,
  linkAssetsRuntimeId,
  supportsLinkAssets,
} from "./link-assets";
import {
  type DocManifest,
  generateDocManifest,
  generateInputDoc,
  generateLinkAssetsManifest,
  type LinkAssetsDocManifest,
} from "./manifest-generator";
import { normalizePath, POSIX_SEP, WINDOWS_SEP } from "./normalize-path";
import {
  getPatchClientRuntime,
  getPatchServerRuntime,
  patchBuildPlaceholder,
  patchImportId,
  patchRuntimeId,
} from "./patch-runtime";
import { cleanUrl, hasOpaqueQuery } from "./query";
import { ReadOncePersistedStore } from "./read-once-persisted-store";
import relativeAssetsTransform from "./relative-assets-transform";
import {
  getRenderAssetsRuntime,
  renderAssetsRuntimeId,
} from "./render-assets-runtime";
import renderAssetsTransform from "./render-assets-transform";
import { isCJSModule } from "./resolve";
import createOptimizer, {
  type VirtualFile,
  virtualPrefix,
} from "./rolldown-plugin";
import { clearScanCache } from "./scan";
import getServerEntryTemplate from "./server-entry-template";

export namespace API {
  /**
   * @deprecated This api targets the legacy asset orchestration and will be
   * removed in a future release. Providing it opts the plugin out of the
   * Marko compiler's built-in asset orchestration (the `linkAssets` compiler
   * option).
   */
  export type getMarkoAssetCodeForEntry = (id: string) => string | void;
}

export interface Options {
  // Defaults to true, set to false to disable automatic component discovery and hydration.
  linked?: boolean;
  // Sets a custom runtimeId to avoid conflicts with multiple copies of Marko on the same page.
  runtimeId?: string;
  // Overrides the Marko translator being used.
  translator?: string;
  // If set, will use the provided string as a variable name and prefix all assets paths with that variable.
  basePathVar?: string;
  // Overrides the Babel config that Marko will use.
  babelConfig?: compiler.Config["babelConfig"];
  // Filter marko files used as entries
  isEntry?: (importee: string, importer: string) => boolean;
  /**
   * Compiles templates so a response can patch the document the browser
   * holds. Marko Run's `patches` option sets it up.
   * @experimental The patch protocol may change in a minor release.
   */
  patches?: boolean;
}

enum InternalFileKind {
  clientEntry,
  serverEntry,
  loadEntry,
  virtual,
}

interface ClientManifest {
  [id: string]: DocManifest | LinkAssetsDocManifest;
}

interface ServerManifest {
  entries: {
    [entryId: string]: string;
  };
  entrySources: {
    [entryId: string]: string;
  };
  loadEntries?: {
    [entryId: string]: string;
  };
  /** Server chunks that read what the browser build makes: its manifest, and a `patches` build's id. */
  chunksNeedingAssets: string[];
  /** A hash of the server's compiled templates, which the id also covers: a page holds their shells. */
  patchTemplates?: string;
  ssrAssetIds: string[];
}

const TEMPLATE_ID_HASH_OPTS = { outputLength: 3 };
const importTagReg = /^<([^>]+)>$/;
const quotedTagReg = /["'`]<[^>\s"'`]+>["'`]/;
// Styles Vite's `assetsInclude` skips (it handles css/preprocessors itself),
// plus zero-runtime stylesheet modules (`*.css.ts`, vanilla-extract and
// friends) -- those look pure, exporting only class name strings, but compiling
// one is what emits its stylesheet.
const styleImportReg =
  /\.(?:css(?:\.[cm]?[jt]s)?|less|s[ac]ss|styl(?:us)?|pcss|postcss)(?:\?|$)/i;
const cssModuleReg = /\.module\.[^.]+(?:\?|$)/;
const optionalWatchFileReg =
  /[\\/](?:([^\\/]+)\.)?(?:marko-tag.json|(?:style|component|component-browser)\.\w+)$/;
// Files that, when changed, can change which tags a template finds.
const taglibFileReg = /[\\/](?:marko|package|(?:[^\\/]+\.)?marko-tag)\.json$/;
// Files that add or remove a tag, in a `tags` or `components` folder under the
// root: templates, and class API entry files named exactly in a tag's folder.
const tagTemplateReg =
  /(?:^|\/)(?:tags|components)\/(?:[^/]+\/)*[^/.][^/]*\.marko$/;
const tagEntryFileReg =
  /(?:^|\/)(?:tags|components)\/(?:[^/]+\/)+(?:[^/]+\.)?(?:renderer|index|code-generator|node-factory|transform(?:er)?|migrate|parse|translate)\.[cm]?[jt]s$/;
const noClientAssetsRuntimeId = "\0no_client_bundles.mjs";
const markoExt = ".marko";
const htmlExt = ".html";
const clientEntryExt = ".client-entry.marko";
const serverEntryExt = ".server-entry.marko";
const loadEntryExt = ".load-entry.marko";
const virtualFileInfix = "-virtual";
const virtualFileReg = /^(.*\.marko)-virtual(\.[^\\/?]+(?:\?.*)?)$/;
const resolveOpts = { skipSelf: true };
const babelConfig = {
  babelrc: false,
  configFile: false,
  browserslistConfigFile: false,
  caller: {
    name: "@marko/vite",
    supportsStaticESM: true,
    supportsDynamicImport: true,
    supportsTopLevelAwait: true,
    supportsExportNamespaceFrom: true,
  },
};
const optimizeKnownTemplatesForRoot = new Map<string, string[]>();
let registeredTagLib = false;

function noop(): undefined {}

export default function markoPlugin(opts: Options = {}): vite.Plugin[] {
  let { linked = true } = opts;
  let runtimeId: string | undefined;
  let basePathVar: string | undefined;
  let baseConfig: compiler.Config;
  let clientConfig: compiler.Config;
  let clientEntryConfig: compiler.Config;
  let clientLoadEntryConfig: compiler.Config;
  let serverConfig: compiler.Config;
  let serverCJSConfig: compiler.Config;
  let serverEntryConfig: compiler.Config;
  let useLinkAssets = false;
  // A `patches` dev server's build id (one per session); a build's is a hash
  // of the browser build, written into the server chunks that read it.
  let devPatchBuild: string | undefined;
  // A `patches` server build's compiled templates, by root relative id.
  const patchTemplates = new Map<string, string>();

  const virtualFiles = new Map<string, VirtualFile | undefined>();
  const optimizers = new Map<string, ReturnType<typeof createOptimizer>>();
  const virtualFilesForTemplate = new Map<string, Set<string>>();
  const virtualFilesResetForTemplate = new Map<string, number>();
  const ssrTransformCache = new Map<string, string>();

  function finishWarmup() {
    const client = optimizers.get("client");
    if (client) client.warmup = undefined;
  }

  function registerVirtualFile(id: string, file: VirtualFile, source: string) {
    virtualFiles.set(id, file);
    if (devServer) {
      let ids = virtualFilesForTemplate.get(source);
      if (!ids) virtualFilesForTemplate.set(source, (ids = new Set()));
      ids.add(id);
    }
  }

  function createVirtualResolver(
    register: (id: string, file: VirtualFile, source: string) => void,
  ): compiler.Config["resolveVirtualDependency"] {
    return (from, dep) => {
      const normalizedFrom = normalizePath(from);
      const resolved = normalizePath(path.join(from, "..", dep.virtualPath));
      // A generated JS module can sit beside a child template. Preserve
      // that directory for its sibling imports and avoid real file names.
      const match = /^(.*\.marko)(\.[^/]+)$/.exec(resolved);
      const id = match
        ? `${match[1]}${virtualFileInfix}${match[2]}`
        : `${normalizedFrom}${virtualFileInfix}.${path.posix.basename(resolved).replace(/[^a-z0-9_.-]+/gi, "_")}`;

      register(
        id,
        { code: dep.code, map: stripSourceRoot(dep.map) },
        normalizedFrom,
      );

      // During development Marko can hoist a child's CSS into a hydration
      // entry and rewrite its relative path to an optimized package import.
      // Keep builds relative so library external rules see a local file.
      return isBuild
        ? relativeImportPath(path.normalize(from), path.normalize(id))
        : virtualPrefix + id;
    };
  }

  let root: string;
  let rootResolveFile: string;

  // Warning diagnostics print once per file+source version (the html and dom
  // compiles of the same source share one print; edits reprint).
  const printedWarnings = new Map<
    string,
    { source: string; labels: Set<string> }
  >();

  // `@marko/compiler` annotates compile errors with the agent cheat-sheet
  // pointer; here we surface warning diagnostics and reshape errors for `id`.
  async function compileAndReportWarnings(
    id: string,
    source: string,
    filename: string,
    config: compiler.Config,
  ) {
    let result: compiler.CompileResult;
    try {
      // A later read from disk must not overwrite Vite's transformed source.
      finishWarmup();
      result = await compiler.compile(source, filename, config);
    } catch (err) {
      if (devServer?.config.server.hmr === false && id === filename) {
        transformWatchFiles.set(id, null);
      }
      throw toBundlerError(err, id);
    }
    let printed = printedWarnings.get(filename);
    if (printed?.source !== source) {
      printedWarnings.set(filename, (printed = { source, labels: new Set() }));
    }
    for (const diag of result.meta.diagnostics) {
      if (diag.type === "warning" && !printed.labels.has(diag.label)) {
        printed.labels.add(diag.label);
        const loc = diag.loc ? `:${diag.loc.start.line}` : "";
        console.warn(
          `[marko] warning: ${path.relative(root, filename)}${loc} ${diag.label}`,
        );
      }
    }
    return result;
  }
  let devEntryFile: string;
  let devEntryFilePosix: string;
  let renderAssetsRuntimeCode: string;
  let linkAssetsRuntimeCode: string;
  // Vite's asset matcher (set in `configResolved`); excludes css, so
  // `isSideEffectFile` adds styles + `.marko`.
  let viteAssetsInclude: (file: string) => boolean = () => false;
  let isTest = false;
  let isBuild = false;
  let hasBuildApp = false;
  let isBuildApp = false;
  let devServer: vite.ViteDevServer;
  let serverManifest: ServerManifest | undefined;
  // Each load entry's stylesheets, read before vite's css plugin prunes a
  // chunk that ended up pure css: it folds such a chunk's css into its
  // static importers and deletes it, but a load entry reaches its template
  // through a dynamic import, which keeps only the pruned chunk's name.
  let loadEntryCss: Map<string, Set<string>> | undefined;
  let basePath = "/";
  let getMarkoAssetFns: undefined | API.getMarkoAssetCodeForEntry[];
  let checkIsEntry: NonNullable<Options["isEntry"]> = () => true;

  const entryIds = new Set<string>();
  const pageAssetIds = new Map<string, string>();
  const loadAssetIds = new Map<string, string>();
  const cachedSources = new Map<string, string>();
  // Template filename → environment name → importing Marko module URL.
  // Styles used only by the prebundle have no live importer to recompile.
  const liveImporters = new Map<string, Map<string, string>>();
  const prebundledCssModules = new Map<string, string>();
  const watchers = new WeakSet<vite.FSWatcher>();
  // A failed compile has no dependency metadata yet.
  const transformWatchFiles = new Map<string, string[] | null>();
  const transformAnalyzedTags = new Map<string, Set<string>>();
  // When a change that can alter any template's compile was last handled.
  let recompiledAt: number | undefined;
  // Resolved ids of a template's explicit bare `import "x"` imports (filled in
  // `transform`); the treeshake hook keeps these, everything else is shakeable.
  const markoSideEffectImportIds = new Set<string>();
  const store = new ReadOncePersistedStore<ServerManifest>(
    `vite-marko${runtimeId ? `-${runtimeId}` : ""}`,
  );
  const isTagsApi = (api: undefined | string) => api === "tags";
  // Kept purely by path: a `.marko` file, a style (or stylesheet module), or a
  // Vite asset.
  const isSideEffectFile = (file: string) =>
    isMarkoFile(file) || styleImportReg.test(file) || viteAssetsInclude(file);

  async function getOptimizedFile(name: string, id: string) {
    const file = (await optimizers.get(name)?.getFiles())?.get(id);
    // A server runner can request the client bundle's stylesheet by URL.
    if (file || name === "client") return file;
    return (await optimizers.get("client")?.getFiles())?.get(id);
  }

  function addHTMLEntry(file: string, entry = file) {
    const id = file + htmlExt;
    virtualFiles.set(id, { code: generateInputDoc(entry) });
    return id;
  }

  // A hydration entry may be the only module importing a child's styles.
  function trackLiveImporter(
    dev: vite.DevEnvironment,
    source: string,
    importer: string,
  ) {
    const { name, moduleGraph } = dev;
    let live = liveImporters.get(source);
    if (!live) liveImporters.set(source, (live = new Map()));
    if (live.has(name)) return;

    live.set(name, moduleGraph.getModuleById(importer)?.url ?? importer);
    // Supersede any in-flight prebundle transform and let Vite
    // give the live import a fresh URL in the browser, too.
    let changed = false;
    for (const id of virtualFilesForTemplate.get(source) || []) {
      if (name === "client") {
        const previous = prebundledCssModules.get(id);
        changed ||=
          previous !== undefined && previous !== virtualFiles.get(id)?.code;
        prebundledCssModules.delete(id);
      }
      for (const mod of moduleGraph.getModulesByFile(id) || []) {
        moduleGraph.invalidateModule(mod);
        mod.lastHMRTimestamp = mod.lastInvalidationTimestamp;
      }
    }
    // Existing consumers need the new class names. A module
    // update cannot reach imports still being transformed.
    if (changed) dev.hot.send({ type: "full-reload" });
  }

  function watch(server: vite.ViteDevServer) {
    const { watcher } = server;
    if (watchers.has(watcher)) return;
    watchers.add(watcher);
    const noHMR = server.config.server.hmr === false;
    watcher.on("all", (type, originalFileName) => {
      const fileName = normalizePath(originalFileName);
      cachedSources.delete(fileName);

      // Extracted styles have no file on disk to notify the watcher.
      if (noHMR) {
        for (const id of virtualFilesForTemplate.get(fileName) || []) {
          watcher.emit("change", id);
        }
      }

      if (type === "unlink") {
        entryIds.delete(fileName);
        liveImporters.delete(fileName);
        transformWatchFiles.delete(fileName);
        transformAnalyzedTags.delete(fileName);
        virtualFilesForTemplate.delete(fileName);
      }

      // With HMR disabled (e.g. Vitest), hotUpdate never runs. Report
      // affected templates as changed so the runner also reruns their tests.
      const templateChanged = noHMR && isMarkoFile(fileName);
      let parents: Set<string> | undefined;
      const lookupChanged =
        noHMR &&
        changesTagLookup(fileName, type === "add" || type === "unlink");
      if (lookupChanged) {
        clearTagLookup();
      } else if (templateChanged) {
        clearScanCache(fileName);
        parents = affectedParents(fileName);
      }
      for (const [id, files] of transformWatchFiles) {
        if (
          lookupChanged ||
          parents?.has(id) ||
          (files ? anyMatch(files, fileName) : templateChanged)
        ) {
          watcher.emit("change", id);
        }
      }
    });
  }

  function changesTagLookup(file: string, addedOrRemoved: boolean) {
    if (taglibFileReg.test(file)) return true;
    if (!addedOrRemoved) return false;
    const relative = path.posix.relative(root, file);
    return (
      tagTemplateReg.test(relative) ||
      tagEntryFileReg.test(relative) ||
      optionalWatchFileReg.test(file)
    );
  }

  function clearTagLookup() {
    compiler.taglib.clearCaches();
    baseConfig.cache!.clear();
    for (const optimizer of optimizers.values()) optimizer.config.cache.clear();
    clearScanCache();
  }

  function affectedParents(fileName: string) {
    // When a child tag template changes, parent templates that analyzed
    // it may need recompilation (e.g., input destructuring changes in
    // Tags API affect the parent's compiled output), and so may theirs: a
    // grandchild's `<return>` decides its parent's tag variable.
    const analyzedBy = new Map<string, string[]>();
    for (const [parent, files] of transformAnalyzedTags) {
      for (const file of files) {
        const parents = analyzedBy.get(file);
        if (parents) parents.push(parent);
        else analyzedBy.set(file, [parent]);
      }
    }
    const changed = new Set([fileName]);
    for (const file of changed) {
      for (const parent of analyzedBy.get(file) || []) {
        // A set visits each entry once, so an import cycle ends the walk.
        changed.add(parent);
      }
    }
    changed.delete(fileName);
    return changed;
  }

  return [
    {
      name: "marko-vite:pre",
      enforce: "pre", // Must be pre to allow us to resolve assets before vite.
      sharedDuringBuild: true,
      configureVitest({ vitest, defineCacheKeyGenerator }) {
        // Only the root server watches files, even for projects that compile
        // their templates on a separate Vite server.
        if (vitest.config.watch) watch(vitest.vite);

        // A template's compile also depends on its child tags, its tag
        // libraries and MARKO_DEBUG, which Vitest's file cache key leaves out.
        // JS imports like `import Child from "<child>"` also use tag lookup.
        defineCacheKeyGenerator?.(({ id, sourceCode }) =>
          isMarkoFile(cleanUrl(id)) || quotedTagReg.test(sourceCode)
            ? false
            : undefined,
        );
      },
      generateBundle(_outputOptions, bundle) {
        if (
          !serverManifest?.loadEntries ||
          this.environment.config.consumer !== "client"
        )
          return;
        loadEntryCss = new Map();
        for (const entryId in serverManifest.loadEntries) {
          loadEntryCss.set(
            entryId,
            collectCssFiles(
              bundle,
              normalizePath(
                path.join(
                  root,
                  toLoadHTMLChunkId(serverManifest.loadEntries[entryId]),
                ),
              ),
            ),
          );
        }
      },
      async buildApp(builder) {
        const { ssr, client } = builder.environments;
        isBuildApp = true;
        if (hasBuildApp || !linked || !ssr || !client) return;
        await builder.build(ssr);
        await builder.build(client);
      },
      async config(config, env) {
        let optimize = env.mode === "production";
        isTest = env.mode === "test";
        isBuild = env.command === "build";
        // A previous server's scan can still be reading files during restart.
        finishWarmup();
        optimizers.clear();
        hasBuildApp = !!config.builder?.buildApp;

        if (isTest) {
          // vitest resolves a plain vite config too, which carries no `test`
          // section, so this cannot assume one is present.
          const { test } = config as any;
          linked = false;
          if ((test?.environment as string | undefined)?.includes("dom")) {
            config.resolve ??= {};
            config.resolve.conditions ??= [];
            config.resolve.conditions.push("browser");
            (test.execArgv ||= []).push("-C", "browser");
          }
        }

        if ("MARKO_DEBUG" in process.env) {
          optimize =
            process.env.MARKO_DEBUG === "false" ||
            process.env.MARKO_DEBUG === "0";
        } else {
          process.env.MARKO_DEBUG = optimize ? "false" : "true";
        }

        runtimeId = opts.runtimeId;
        basePathVar = opts.basePathVar;
        checkIsEntry = opts.isEntry || checkIsEntry;

        if ("BASE_URL" in process.env && config.base == null) {
          config.base = process.env.BASE_URL;
        }

        root = normalizePath(config.root || process.cwd());
        rootResolveFile = path.join(root, "_.js");
        baseConfig = {
          // Marko registers styles during analysis. Keep the analysis cache
          // with the virtual files it populated, across outputs of this config.
          cache: new Map(),
          // Class API analysis makes load imports eager in hot mode.
          hot: !isBuild && !isTest,
          optimize,
          runtimeId,
          babelConfig,
          sourceMaps: true,
          writeVersionComment: false,
          resolveVirtualDependency: createVirtualResolver(registerVirtualFile),
          optimizeKnownTemplates: optimize
            ? getKnownTemplates(root)
            : undefined,
        };

        if (linked) {
          (baseConfig as any).markoViteLinked = linked;
        }

        // Typed once `@marko/compiler` declares the option, like the linked flag.
        if (opts.patches) {
          if (opts.linked === false) {
            throw new Error(
              "The `patches` option needs linked mode, which `linked: false` turns off. A patch build's id is a hash of its browser build, which only a linked build sees, so unlinked builds would all share one id and accept each other's pages. Remove `linked: false`.",
            );
          }
          (baseConfig as any).patches = true;
          if (!isBuild) devPatchBuild = Date.now().toString(36);
        }

        useLinkAssets = linked && supportsLinkAssets(opts.translator);

        if (useLinkAssets) {
          baseConfig.linkAssets = {
            runtime: linkAssetsRuntimeId,
            onAsset(kind, filename, assetId) {
              const file = normalizePath(filename);
              if (kind === "page") {
                pageAssetIds.set(file, assetId);
              } else if (isBuild) {
                if (serverManifest) {
                  (serverManifest.loadEntries ??= {})[assetId] = normalizePath(
                    path.relative(root, file),
                  );
                }
              } else if (devServer && !loadAssetIds.has(file)) {
                loadAssetIds.set(file, assetId);
                // The template may have already been transformed before it
                // was known to be lazily loaded. Re-transform it so its
                // compiled output includes the dev asset registration.
                const { moduleGraph } = devServer.environments.ssr;
                const mods = moduleGraph.getModulesByFile(file);
                if (mods) {
                  for (const mod of mods) {
                    moduleGraph.invalidateModule(mod);
                  }
                }
              }
            },
          };
        }

        const cjsInteropMarkoVite = {
          filter:
            isBuild || isTest ? undefined : (path: string) => !/^\./.test(path),
        };

        clientConfig = {
          ...baseConfig,
          output: "dom",
          // In a linked build, keep the compiled AST so `transform` can read a
          // template's side effect imports for tree-shaking without re-parsing
          // (see below).
          ast: isBuild && linked,
        };
        // Keep the client AST and extracted style maps for page entries too.
        clientEntryConfig = { ...clientConfig, output: "hydrate" };
        serverConfig = {
          ...baseConfig,
          output: "html",
        };
        serverCJSConfig = {
          ...serverConfig,
          cjsInteropMarkoVite,
        } as any;
        serverEntryConfig = {
          ...serverConfig,
          entry: "page",
        };
        clientLoadEntryConfig = {
          ...clientConfig,
          entry: "load",
        };

        compiler.configure(baseConfig);
        // A patch build's main runtime entry is its `patch` entry.
        if (
          opts.patches &&
          !compiler
            .getRuntimeEntryFiles("html", opts.translator)[0]
            ?.endsWith("/patch")
        ) {
          throw new Error(
            "The `patches` option needs a Marko runtime with patch support, and the installed one has no `html/patch` entry: pages would compile without patches and `@marko/vite/patch` would have nothing to serve. Install a Marko 6 release with `patches` support.",
          );
        }
        devEntryFile = path.join(root, "index.html");
        devEntryFilePosix = normalizePath(devEntryFile);
        renderAssetsRuntimeCode = getRenderAssetsRuntime({
          isBuild,
          basePathVar,
          runtimeId,
        });
        linkAssetsRuntimeCode = getLinkAssetsRuntime({
          isBuild,
          basePathVar,
          runtimeId,
        });

        if (!registeredTagLib) {
          registeredTagLib = true;
          compiler.taglib.register("@marko/vite", {
            translate: cjsInteropTranslate,
            transform: globImportTransformer,
            "<head>": { transformer: renderAssetsTransform },
            "<body>": { transformer: renderAssetsTransform },
            "<*>": { transformer: relativeAssetsTransform },
          });
        }

        if (basePathVar) {
          config.experimental ??= {};

          if (config.experimental.renderBuiltUrl) {
            throw new Error(
              "Cannot use @marko/vite `basePathVar` with Vite's `renderBuiltUrl` option.",
            );
          }

          const assetsDir =
            config.build?.assetsDir?.replace(/[/\\]$/, "") ?? "assets";
          const assetsDirLen = assetsDir.length;
          const assetsDirEnd = assetsDirLen + 1;
          const trimAssertsDir = (fileName: string) => {
            if (fileName.startsWith(assetsDir)) {
              switch (fileName[assetsDirLen]) {
                case POSIX_SEP:
                case WINDOWS_SEP:
                  return fileName.slice(assetsDirEnd);
              }
            }

            return fileName;
          };
          config.experimental.renderBuiltUrl = (
            fileName,
            { hostType, ssr },
          ) => {
            switch (hostType) {
              case "html":
                return trimAssertsDir(fileName);
              case "js":
                return {
                  runtime: `${
                    ssr
                      ? basePathVar
                      : `$mbp${runtimeId ? `_${runtimeId}` : ""}`
                  }+${JSON.stringify(trimAssertsDir(fileName))}`,
                };
              default:
                return { relative: true };
            }
          };
        }

        return {
          resolve: {
            alias: [
              {
                find: /^~(?!\/)/,
                replacement: "",
              },
            ],
          },
        };
      },
      configEnvironment(name, config) {
        const isSSR = name === "ssr";

        if (isSSR) {
          const { noExternal } = (config.resolve ??= {});
          if (noExternal !== true) {
            const noExternalReg = /\.marko$/;
            if (noExternal) {
              if (Array.isArray(noExternal)) {
                config.resolve.noExternal = [...noExternal, noExternalReg];
              } else {
                config.resolve.noExternal = [noExternal, noExternalReg];
              }
            } else {
              config.resolve.noExternal = noExternalReg;
            }
          }
        }

        if (isBuild) {
          config.build ??= {};
          config.build.rolldownOptions ??= {};
          if (!config.build.rolldownOptions.output) {
            config.build.rolldownOptions.output = {
              // By default use `_[hash]` instead of `[name]-[hash]` because for chunk names the `[name]` is
              // not deterministic (it's based on chunk.moduleIds order).
              // For the server build vite will still output code split chunks to the `assets` directory by default.
              // this is problematic since you might have server assets in your client assets folder.
              // Here we change the default chunkFileNames config to instead output to the outDir directly.
              chunkFileNames: isSSR
                ? "_[hash].js"
                : `${config.build?.assetsDir?.replace(/[/\\]$/, "") ?? "assets"}/_[hash].js`,
            };
          }

          if (linked && !isSSR) {
            // Marko is the only source of side effects: default every module to
            // side effect free (kept: `.marko`, assets, and bare imports).
            // That a side effect has to originate from a Marko file is the
            // policy, not a gap: a bare `import "x"` counts when a `.marko`
            // file writes it, and one written in a plain `.js` module does not.
            // Only safe when linked, ie when this plugin owns the client build
            // and its entries are Marko pages. Unlinked consumers (Storybook,
            // vitest) hand Vite entries of their own whose modules run for
            // their side effects, so there the default policy has to stand.
            const treeshake = config.build.rolldownOptions.treeshake;
            const userModuleSideEffects =
              treeshake && typeof treeshake === "object"
                ? treeshake.moduleSideEffects
                : undefined;
            // Only compose when we can defer to the user's value (a function or
            // nothing); leave an explicit array/string/"no-external" untouched.
            if (
              treeshake !== false &&
              (userModuleSideEffects == null ||
                typeof userModuleSideEffects === "function")
            ) {
              config.build.rolldownOptions.treeshake = {
                ...(typeof treeshake === "object" ? treeshake : undefined),
                moduleSideEffects: (id, external) => {
                  const userValue = userModuleSideEffects?.(id, external);
                  if (userValue != null) return userValue;
                  // Let vite handle externals as it normally would.
                  if (external) return undefined;
                  return markoSideEffectImportIds.has(id) ||
                    isSideEffectFile(cleanUrl(id))
                    ? undefined
                    : false;
                },
              };
            }
          }
        } else {
          // A live transform can run between the optimizer compiling a
          // template and writing its bundle. Keep its JS and styles together.
          const files = new Map<string, VirtualFile>();
          const optimizer = createOptimizer(
            {
              ...(isSSR ? serverConfig : clientConfig),
              resolveVirtualDependency: createVirtualResolver((id, file) =>
                files.set(id, file),
              ),
            },
            files,
            () => devServer?.environments[name]?.depsOptimizer?.metadata,
            name === "client"
              ? {
                  ...clientConfig,
                  resolveVirtualDependency: createVirtualResolver(
                    (id, file, source) => {
                      files.set(id, file);
                      registerVirtualFile(id, file, source);
                    },
                  ),
                }
              : undefined,
          );
          optimizers.set(name, optimizer);
          // Let Vite merge these options without mutating the original
          // config it uses to recreate the optimizer on server restart.
          return {
            optimizeDeps: {
              extensions: [".marko"],
              include: isSSR
                ? undefined
                : compiler.getRuntimeEntryFiles("dom", opts.translator),
              entries:
                isTest || config.optimizeDeps?.entries != null
                  ? undefined
                  : [
                      "**/*.marko",
                      "!**/__snapshots__/**",
                      "!**/__tests__/**",
                      "!**/coverage/**",
                    ],
              rolldownOptions: { plugins: optimizer.plugins },
            },
          };
        }
      },
      configResolved(config) {
        basePath = config.base;
        viteAssetsInclude = config.assetsInclude;
        getMarkoAssetFns = undefined;
        for (const plugin of config.plugins) {
          const fn = plugin.api?.getMarkoAssetCodeForEntry as
            undefined | API.getMarkoAssetCodeForEntry;
          if (fn) {
            if (getMarkoAssetFns) {
              getMarkoAssetFns.push(fn);
            } else {
              getMarkoAssetFns = [fn];
            }
          }
        }

        if (getMarkoAssetFns && useLinkAssets) {
          // TODO: remove once the deprecated `getMarkoAssetCodeForEntry` api
          // is dropped. Its entries target the legacy asset runtime, so any
          // plugin providing it opts the build out of the compiler's
          // built-in asset orchestration.
          useLinkAssets = false;
          for (const compileConfig of [
            baseConfig,
            clientConfig,
            clientEntryConfig,
            clientLoadEntryConfig,
            serverConfig,
            serverCJSConfig,
            serverEntryConfig,
          ]) {
            delete compileConfig.linkAssets;
          }
          for (const optimizer of optimizers.values()) {
            delete optimizer.config.linkAssets;
            delete optimizer.warmup?.linkAssets;
          }

          compiler.configure(baseConfig);
        }
      },
      configureServer(_server) {
        // Inline plugin instances survive server.restart(). The old server
        // can populate the new analysis cache while Vite resolves its config.
        if (devServer) {
          baseConfig.cache!.clear();
          virtualFiles.clear();
          virtualFilesForTemplate.clear();
          virtualFilesResetForTemplate.clear();
          liveImporters.clear();
          prebundledCssModules.clear();
        }
        devServer = _server;
        if (_server.config.server.watch !== null) watch(_server);
      },

      async hotUpdate(ctx) {
        const fileName = normalizePath(ctx.file);
        if (changesTagLookup(fileName, ctx.type !== "update")) {
          // Any template may now find a different tag or sibling file, so every
          // one is recompiled. This hook runs once per environment per change.
          if (recompiledAt !== ctx.timestamp) {
            recompiledAt = ctx.timestamp;
            clearTagLookup();
            for (const file of liveImporters.keys()) {
              for (const id of virtualFilesForTemplate.get(file) || []) {
                virtualFiles.set(id, undefined);
              }
            }
            // A reload can drop a direct import and keep only the prebundle.
            liveImporters.clear();
            for (const env of Object.values(devServer.environments)) {
              for (const [file, mods] of env.moduleGraph.fileToModulesMap) {
                if (file.endsWith(markoExt) || virtualFiles.has(file)) {
                  for (const mod of mods) env.moduleGraph.invalidateModule(mod);
                }
              }
            }
            devServer.hot.send({ type: "full-reload" });
          }
          return [];
        }

        // The compile cache checks a template's content and dependencies
        // itself, but the dependency scan only knows the file changed.
        clearScanCache(fileName);
        const modules = new Set(ctx.modules);

        for (const file of affectedParents(fileName)) {
          const mods = this.environment.moduleGraph.getModulesByFile(file);
          if (mods) {
            for (const mod of mods) modules.add(mod);
          }
        }

        // When a .marko file changes, its virtual dependencies (e.g.,
        // extracted CSS from style {} blocks) also need to be included
        // in the HMR update so the browser receives the new content.
        const virtualFileIds = virtualFilesForTemplate.get(fileName);
        if (
          virtualFileIds &&
          liveImporters.get(fileName)?.has(this.environment.name)
        ) {
          // The first environment may have already refreshed these files
          // by the time the next environment handles the same edit.
          const shouldReset =
            virtualFilesResetForTemplate.get(fileName) !== ctx.timestamp;
          if (shouldReset) {
            virtualFilesResetForTemplate.set(fileName, ctx.timestamp);
          }

          for (const id of virtualFileIds) {
            if (shouldReset) virtualFiles.set(id, undefined);
            const mods = this.environment.moduleGraph.getModulesByFile(id);
            if (mods) {
              for (const mod of mods) {
                this.environment.moduleGraph.invalidateModule(mod);
                modules.add(mod);
              }
            }
          }
        }

        if (linked && this.environment.name === "ssr") {
          const previous = new Map<vite.EnvironmentModuleNode, string>();

          for (const mod of modules) {
            const code = ssrTransformCache.get(mod.id!);
            if (code !== undefined) {
              previous.set(mod, code);
            }
          }

          if (previous.size) {
            let reload = false;
            for (const [mod, prevCode] of previous) {
              await this.environment.transformRequest(mod.id!);
              if (
                prevCode !== ssrTransformCache.get(mod.id!) &&
                !devServer.environments.client.moduleGraph.getModulesByFile(
                  mod.id!,
                )
              ) {
                reload = true;
              }
            }

            if (reload) {
              devServer.hot.send({ type: "full-reload" });
            }
          }
        }

        if (modules.size !== ctx.modules.length) {
          return [...modules];
        }
      },

      async options(inputOptions) {
        if (isBuild && this.environment.name !== "ssr") {
          // Reset the per-build tree-shaking set (eg for `vite build --watch`).
          markoSideEffectImportIds.clear();
        }

        if (linked && isBuild) {
          if (this.environment.name === "ssr") {
            serverManifest = {
              entries: {},
              entrySources: {},
              chunksNeedingAssets: [],
              ssrAssetIds: [],
            };
            patchTemplates.clear();
          } else {
            if (!isBuildApp && !serverManifest) {
              serverManifest = await store.read().catch(noop);
            }

            if (serverManifest) {
              const htmlInputs: string[] = [];
              for (const entry of Object.values(serverManifest.entries)) {
                const file = normalizePath(path.join(root, entry));
                htmlInputs.push(addHTMLEntry(file, toClientEntryId(file)));
              }
              for (const entry of Object.values(
                serverManifest.loadEntries || {},
              )) {
                const file = toLoadEntryId(
                  normalizePath(path.join(root, entry)),
                );
                htmlInputs.push(addHTMLEntry(file));
              }

              if (htmlInputs.length === 0) {
                inputOptions.input = noClientAssetsRuntimeId;
              } else {
                inputOptions.input = htmlInputs;
                for (const entry in serverManifest.entrySources) {
                  const id = normalizePath(path.resolve(root, entry));
                  entryIds.add(id);
                  cachedSources.set(id, serverManifest.entrySources[entry]);
                }
              }
            } else {
              this.error(
                `You must run the "ssr" build before the "browser" build.`,
              );
            }
          }
        }
      },
      async resolveId(importee, importer, importOpts, ssr = importOpts.ssr) {
        // An explicit bare `import "x"` only says *x* has side effects, but x's
        // own side effects usually live in the modules it imports (eg terser
        // installs `AST_Toplevel#resolve_defines` from a bare
        // `import "./global-defs.js"`). Carry the marking downstream so the
        // whole subgraph a template opted into keeps its side effects. This
        // stops at `.marko`/style/asset ids, which are never added to the set,
        // so a template's own imports stay shakeable.
        if (
          linked &&
          isBuild &&
          !ssr &&
          importer &&
          markoSideEffectImportIds.has(importer)
        ) {
          const resolved = await this.resolve(importee, importer, {
            ...importOpts,
            skipSelf: true,
          });

          if (
            resolved &&
            !resolved.external &&
            !isSideEffectFile(cleanUrl(resolved.id))
          ) {
            markoSideEffectImportIds.add(resolved.id);
          }
        }

        switch (importee) {
          case cjsInteropHelpersId:
          case renderAssetsRuntimeId:
          case linkAssetsRuntimeId:
          case noClientAssetsRuntimeId:
          case patchRuntimeId:
            return importee;
          case patchImportId:
            if (!opts.patches) {
              this.error(
                `"${patchImportId}" serves the \`patches\` option, which this build does not enable.`,
              );
            }
            return patchRuntimeId;
        }

        if (importee.startsWith(virtualPrefix)) {
          const id = importee.slice(virtualPrefix.length);
          const source = virtualFileReg.exec(id)?.[1];
          if (!source || !virtualFiles.has(id)) return null;
          if (importer && this.environment.mode === "dev") {
            trackLiveImporter(this.environment, source, cleanUrl(importer));
          }
          return id;
        }

        if (virtualFiles.has(cleanUrl(importee))) {
          return importee;
        }

        if (importer) {
          const tagName = importTagReg.exec(importee)?.[1];
          importer = cleanUrl(importer);

          if (tagName) {
            if (
              devServer?.config.server.hmr === false &&
              !isMarkoFile(importer)
            ) {
              transformWatchFiles.set(importer, []);
            }
            const tagDef = compiler.taglib
              .buildLookup(path.dirname(importer))
              .getTag(tagName);
            return tagDef && (tagDef.template || tagDef.renderer);
          }
        }

        const originalImportee = importee;
        let importeeInfo = getMarkoFileInfo(importee);
        if (importeeInfo) {
          // A cached bundle can request CSS by a browser URL or through a
          // symlink before the template is compiled. Let Vite resolve it.
          importee = importeeInfo.sourceId;
        } else if (!(importOpts as any).scan) {
          if (
            ssr &&
            linked &&
            importer &&
            importer[0] !== "\0" &&
            (importer !== devEntryFile ||
              normalizePath(importer) !== devEntryFilePosix) && // Vite tries to resolve against an `index.html` in some cases, we ignore it here.
            isMarkoFile(importee) &&
            !getMarkoFileInfo(importer) &&
            !isMarkoFile(importer) &&
            checkIsEntry(
              normalizePath(path.resolve(importer, "..", importee)),
              importer,
            )
          ) {
            importeeInfo = {
              kind: InternalFileKind.serverEntry,
              sourceId: importee as `${string}.marko`,
            };
          } else if (
            !ssr &&
            isBuild &&
            importer &&
            isMarkoFile(importee) &&
            this.getModuleInfo(importer)?.isEntry
          ) {
            importeeInfo = {
              kind: InternalFileKind.clientEntry,
              sourceId: importee as `${string}.marko`,
            };
          }
        }

        if (importeeInfo) {
          const resolved =
            importee[0] === "."
              ? {
                  id: normalizePath(
                    importer
                      ? path.resolve(importer, "..", importee)
                      : path.resolve(root, importee),
                  ),
                }
              : await this.resolve(importee, importer, resolveOpts);

          if (resolved) {
            resolved.id = toMarkoFileId(cleanUrl(resolved.id), importeeInfo);
          } else if (importeeInfo.kind === InternalFileKind.virtual) {
            // A cached optimized bundle can outlive a renamed child template.
            const local = normalizePath(path.join(root, originalImportee));
            return devServer &&
              (await getOptimizedFile(this.environment.name, cleanUrl(local)))
              ? local
              : originalImportee;
          }

          return resolved;
        }

        if (importer) {
          const importerInfo = getMarkoFileInfo(importer);
          if (importerInfo) {
            importer = importerInfo.sourceId;

            if (importee[0] === ".") {
              const resolved = normalizePath(
                path.resolve(importer, "..", importee),
              );
              if (resolved === normalizePath(importer)) return resolved;
            }

            return this.resolve(importee, importer, resolveOpts);
          }
        }

        return null;
      },
      async load(rawId) {
        const id = cleanUrl(rawId);
        // Vite adds ?direct when the browser requests a stylesheet.
        if (
          hasOpaqueQuery(rawId) &&
          !(virtualFileReg.test(id) && /[?&]direct(?:&|$)/.test(rawId))
        )
          return null;

        switch (id) {
          case cjsInteropHelpersId:
            return cjsInteropHelpersCode;
          case renderAssetsRuntimeId:
            return renderAssetsRuntimeCode;
          case linkAssetsRuntimeId:
            return linkAssetsRuntimeCode;
          case noClientAssetsRuntimeId:
            return "NO_CLIENT_ASSETS";
          case patchRuntimeId: {
            const client = this.environment.config.consumer === "client";
            const [runtime] = compiler.getRuntimeEntryFiles(
              client ? "dom" : "html",
              opts.translator,
            );
            return client
              ? getPatchClientRuntime(runtime)
              : getPatchServerRuntime(runtime, devPatchBuild);
          }
        }

        const info = getMarkoFileInfo(id);
        if (info) {
          switch (info.kind) {
            case InternalFileKind.serverEntry: {
              entryIds.add(info.sourceId);
              return (
                cachedSources.get(info.sourceId) ||
                (await fs.promises
                  .readFile(info.sourceId, "utf8")
                  .catch(noop)) ||
                null
              );
            }
            case InternalFileKind.clientEntry:
            case InternalFileKind.loadEntry: {
              // The goal below is to cached source content when in linked mode
              // to avoid loading from disk for both server and browser builds.
              // This is to support virtual Marko entry files.
              return (
                cachedSources.get(info.sourceId) ||
                (await fs.promises
                  .readFile(info.sourceId, "utf8")
                  .catch(noop)) ||
                null
              );
            }
            case InternalFileKind.virtual: {
              // A browser may request the CSS before its immutable JS, or
              // import the same template both directly and via a prebundle.
              const { name } = this.environment;
              const importer = liveImporters.get(info.sourceId)?.get(name);
              if (
                importer &&
                !virtualFiles.get(id) &&
                this.environment.mode === "dev"
              ) {
                // CSS can arrive first after an edit, even when the page
                // stopped requesting the direct import. Refresh it on demand.
                await this.environment.transformRequest(importer);
              }
              let optimized;
              if (devServer && !importer) {
                optimized = await getOptimizedFile(name, id);
                // The live import may have resolved during the disk read.
                if (liveImporters.get(info.sourceId)?.has(name)) {
                  optimized = null;
                } else if (
                  optimized &&
                  name === "client" &&
                  devServer.config.server.hmr !== false &&
                  rawId === id &&
                  cssModuleReg.test(id)
                ) {
                  prebundledCssModules.set(id, optimized.code);
                }
              }
              return optimized || virtualFiles.get(id) || null;
            }
          }
        }

        return virtualFiles.get(id) || cachedSources.get(id) || null;
      },
      async transform(source, rawId) {
        if (hasOpaqueQuery(rawId)) return null;

        const id = cleanUrl(rawId);
        const info = getMarkoFileInfo(id);
        const isSSR = this.environment.name === "ssr";
        const isClientEntry = info?.kind === InternalFileKind.clientEntry;
        const isServerEntry = info?.kind === InternalFileKind.serverEntry;
        const isLoadEntry = info?.kind === InternalFileKind.loadEntry;

        if (isServerEntry && !useLinkAssets) {
          // TODO: remove this branch once the legacy (pre `linkAssets`
          // compiler option) asset orchestration is dropped.
          const fileName = info.sourceId;
          let mainEntryData: string;
          cachedSources.set(fileName, source);

          if (isBuild) {
            const relativeFileName = normalizePath(
              path.relative(root, fileName),
            );
            const entryId = toEntryId(relativeFileName);
            serverManifest!.entries[entryId] = relativeFileName;
            serverManifest!.entrySources[relativeFileName] = source;
            mainEntryData = JSON.stringify(entryId);
          } else {
            mainEntryData = JSON.stringify(
              await generateDocManifest(
                basePath,
                await devServer.transformIndexHtml(
                  "/",
                  generateInputDoc(
                    fileNameToURL(toClientEntryId(fileName), root),
                  ),
                ),
              ),
            );
          }

          const entryData = [mainEntryData];
          if (getMarkoAssetFns) {
            for (const getMarkoAsset of getMarkoAssetFns) {
              const asset = getMarkoAsset(fileName);
              if (asset) {
                entryData.push(asset);
              }
            }
          }

          let markoAPI: string | undefined;
          if ("transformRequest" in this.environment) {
            const entryMod =
              this.environment.moduleGraph.getModuleById(fileName);
            await this.environment.transformRequest(fileName);
            markoAPI = this.getModuleInfo(fileName)?.meta.markoAPI;
            // transformRequest above re-populates the module's transformResult
            // which prevents the SSR module runner from detecting that it was
            // invalidated. Re-invalidate so the runner properly re-evaluates it.

            if (entryMod) {
              this.environment.moduleGraph.invalidateModule(entryMod);
            }
          } else {
            markoAPI = (await this.load({ id: fileName }))?.meta.markoAPI;
          }

          source = await getServerEntryTemplate({
            fileName,
            entryData,
            runtimeId,
            basePathVar: isBuild ? basePathVar : undefined,
            tagsAPI: isTagsApi(markoAPI),
          });
        }

        if (!isMarkoFile(id)) {
          if (!isBuild && isSSR) {
            const ext = path.extname(id);
            if (
              ext === ".cjs" ||
              (ext === ".js" && isCJSModule(id, rootResolveFile))
            ) {
              try {
                return await transformCjsToEsm(source, id);
              } catch {
                return null;
              }
            }
          }

          return null;
        }

        const fileName =
          isClientEntry || isLoadEntry || (isServerEntry && useLinkAssets)
            ? info.sourceId
            : id;

        if (isServerEntry && useLinkAssets) {
          cachedSources.set(fileName, source);
        }

        if (isSSR) {
          if (linked) {
            cachedSources.set(id, source);
          }

          if (!info && isCJSModule(id, rootResolveFile)) {
            if (isBuild) {
              const { code, map, meta } = await compileAndReportWarnings(
                id,
                source,
                id,
                serverCJSConfig,
              );

              return {
                code,
                map: stripSourceRoot(map),
                meta: { markoAPI: meta.api },
              };
            }
          }
        }

        const compiled = await compileAndReportWarnings(
          id,
          source,
          fileName,
          isSSR
            ? isCJSModule(id, rootResolveFile)
              ? serverCJSConfig
              : isServerEntry && useLinkAssets
                ? serverEntryConfig
                : serverConfig
            : isClientEntry
              ? clientEntryConfig
              : isLoadEntry
                ? clientLoadEntryConfig
                : clientConfig,
        );

        const { meta } = compiled;
        let { code } = compiled;

        if (opts.patches && isBuild && isSSR) {
          patchTemplates.set(normalizePath(path.relative(root, id)), code);
        }

        if (linked && isBuild && !isSSR && compiled.ast) {
          // Record every bare `import "x"` the template compiles to so the
          // treeshake hook keeps it (externals are left for vite to handle).
          // Files `isSideEffectFile` already keeps (`.marko`, styles, assets)
          // are skipped: adding them would seed the propagation below with, eg,
          // every page template, which would mark the entire client graph.
          let resolvingSideEffectImports: Promise<unknown>[] | undefined;
          for (const node of compiled.ast.program.body) {
            if (
              node.type === "ImportDeclaration" &&
              node.specifiers.length === 0
            ) {
              (resolvingSideEffectImports ??= []).push(
                this.resolve(node.source.value, fileName, resolveOpts).then(
                  (resolved) => {
                    if (
                      resolved &&
                      !resolved.external &&
                      !isSideEffectFile(cleanUrl(resolved.id))
                    ) {
                      markoSideEffectImportIds.add(resolved.id);
                    }
                  },
                ),
              );
            }
          }
          if (resolvingSideEffectImports) {
            await Promise.all(resolvingSideEffectImports);
          }
        }

        if (isServerEntry && useLinkAssets) {
          // With the compiler's built-in asset orchestration the compiler
          // generates the server entry wrapper itself and reports the page
          // asset id through `linkAssets.onAsset` during the compile above.
          const assetId = pageAssetIds.get(normalizePath(fileName));

          if (!assetId) {
            return this.error(
              `@marko/vite: the Marko compiler did not report an asset id for ${fileName}.`,
            );
          }

          if (isBuild) {
            const relativeFileName = normalizePath(
              path.relative(root, fileName),
            );
            serverManifest!.entries[assetId] = relativeFileName;
            serverManifest!.entrySources[relativeFileName] = source;
          } else {
            code += getRegisterAssetsCode(
              assetId,
              JSON.stringify(
                await generateLinkAssetsManifest(
                  basePath,
                  await devServer.transformIndexHtml(
                    "/",
                    generateInputDoc(
                      fileNameToURL(toClientEntryId(fileName), root),
                    ),
                  ),
                  assetId,
                ),
              ),
            );
          }
        }

        if (isSSR && devServer && useLinkAssets && !info) {
          // In dev, a lazily loaded (`import ... with { load }`) template
          // registers its asset manifest as part of its own compiled output.
          // The importing page always imports it on the server before
          // rendering, so the registration runs before assets can flush.
          const loadAssetId = loadAssetIds.get(normalizePath(fileName));
          if (loadAssetId) {
            code += getRegisterAssetsCode(
              loadAssetId,
              JSON.stringify(
                getDevLoadAssetsManifest(
                  fileNameToURL(toLoadEntryId(fileName), root).slice(1),
                ),
              ),
            );
          }
        }

        if (serverManifest && isClientEntry) {
          for (const assetId of serverManifest.ssrAssetIds) {
            code += `\nimport "${relativeImportPath(id, path.resolve(root, assetId))}";`;
          }
        }

        if (!isTest && devServer && !isTagsApi(meta.api)) {
          code += `\nif (import.meta.hot) import.meta.hot.accept(() => {});`;
        }

        if (devServer) {
          if (isSSR && !isServerEntry) {
            ssrTransformCache.set(id, code);
          }
          if (!info) {
            transformWatchFiles.set(id, meta.watchFiles);
          }
          if (meta.analyzedTags) {
            const files = new Set<string>();
            transformAnalyzedTags.set(id, files);
            if (isClientEntry || (isServerEntry && useLinkAssets)) {
              files.add(normalizePath(info.sourceId));
            }
            for (const file of meta.analyzedTags) {
              files.add(normalizePath(file));
            }
          }
        } else {
          for (const file of meta.watchFiles) {
            this.addWatchFile(file);
          }
        }

        return {
          code,
          // Omit the legacy server wrapper's map without disabling style maps
          // for templates analyzed while compiling it.
          map:
            isServerEntry && !useLinkAssets
              ? undefined
              : stripSourceRoot(compiled.map),
          meta: { markoAPI: meta.api },
        };
      },
    },
    {
      name: "marko-vite:post",
      apply: "build",
      enforce: "post", // We use a "post" plugin to allow us to read the final generated `.html` from vite.,
      sharedDuringBuild: true,
      transform(_source, id, opts) {
        if (!opts?.ssr && cssModuleReg.test(id)) {
          // CSS modules in vite tree shake, however when coupled with
          // Marko (which leaves code on the server) this leads to no
          // reference to the css module and causes it to be removed
          // even when it should not be. Here we say all css moduleish
          // files should not tree shake.
          return {
            moduleSideEffects: "no-treeshake",
          };
        }
      },
      async generateBundle(outputOptions, bundle, isWrite) {
        if (!serverManifest) {
          return;
        }

        if (!isWrite) {
          this.error(
            `Linked builds are currently only supported when in "write" mode.`,
          );
        }

        if (this.environment.name === "ssr") {
          const dir = outputOptions.dir
            ? path.resolve(outputOptions.dir)
            : path.resolve(outputOptions.file!, "..");

          for (const fileName in bundle) {
            const chunk = bundle[fileName];

            if (chunk.type === "chunk") {
              if (
                chunk.moduleIds.includes(
                  useLinkAssets ? linkAssetsRuntimeId : renderAssetsRuntimeId,
                ) ||
                chunk.moduleIds.includes(patchRuntimeId)
              ) {
                serverManifest.chunksNeedingAssets.push(
                  path.resolve(dir, fileName),
                );
              }
            }
          }

          if (patchTemplates.size) {
            const hash = crypto.createHash("sha256");
            for (const id of [...patchTemplates.keys()].sort()) {
              hash.update(id + "\0" + patchTemplates.get(id) + "\0");
            }
            serverManifest.patchTemplates = hash.digest("base64url");
          }

          if (serverManifest.loadEntries) {
            // Cache lazily loaded entry sources so the browser build can
            // compile them without reading from disk (supporting virtual
            // Marko files).
            for (const entryId in serverManifest.loadEntries) {
              const relativeFileName = serverManifest.loadEntries[entryId];
              if (!serverManifest.entrySources[relativeFileName]) {
                const source = cachedSources.get(
                  normalizePath(path.join(root, relativeFileName)),
                );
                if (source) {
                  serverManifest.entrySources[relativeFileName] = source;
                }
              }
            }
          }

          serverManifest.ssrAssetIds = [];
          for (const moduleId of this.getModuleIds()) {
            if (moduleId.startsWith(root)) {
              const module = this.getModuleInfo(moduleId);
              if (module?.meta["vite:asset"]) {
                serverManifest.ssrAssetIds.push(
                  "." + moduleId.slice(root.length),
                );
              }
            }
          }

          if (!isBuildApp) {
            store.write(serverManifest);
          }
        } else {
          const clientManifest: ClientManifest = {};
          let appended = "";

          if (
            isEmpty(serverManifest.entries) &&
            isEmpty(serverManifest.loadEntries)
          ) {
            for (const chunkId in bundle) {
              const chunk = bundle[chunkId];
              if (
                chunk.type === "chunk" &&
                chunk.facadeModuleId === noClientAssetsRuntimeId
              ) {
                delete bundle[chunkId];
                delete bundle[chunkId + ".map"];
              }
            }
          } else {
            for (const entryId in serverManifest.entries) {
              const fileName = serverManifest.entries[entryId];
              const chunkId = fileName + htmlExt;
              const chunk = bundle[chunkId];

              if (chunk?.type === "asset") {
                clientManifest[entryId] = useLinkAssets
                  ? await generateLinkAssetsManifest(
                      basePath,
                      chunk.source.toString(),
                    )
                  : ({
                      ...(await generateDocManifest(
                        basePath,
                        chunk.source.toString(),
                      )),
                      preload: undefined, // clear out preload for prod builds.
                    } as any);

                delete bundle[chunkId];
              } else {
                this.error(
                  `Marko template had unexpected output from vite, ${fileName}`,
                );
              }
            }

            if (serverManifest.loadEntries) {
              for (const entryId in serverManifest.loadEntries) {
                const fileName = serverManifest.loadEntries[entryId];
                const chunkId = toLoadHTMLChunkId(fileName);
                const chunk = bundle[chunkId];

                if (chunk?.type === "asset") {
                  // Vite only writes stylesheet links into the html document
                  // for statically imported css, but a load entry's component
                  // code sits behind a dynamic import and hydrates html that
                  // was already server rendered. Any css reachable from the
                  // load entry must flush with that html to avoid FOUC, so
                  // it's injected into the document before partitioning
                  // (making it part of the render blocking group).
                  let html = chunk.source.toString();
                  let cssLinks = "";
                  for (const cssFileName of loadEntryCss?.get(entryId) || []) {
                    cssLinks += `<link rel="stylesheet" href=${JSON.stringify(
                      basePath + cssFileName,
                    )}>`;
                  }
                  if (cssLinks) {
                    html = html.replace("</head>", `${cssLinks}</head>`);
                  }

                  clientManifest[entryId] = await generateLinkAssetsManifest(
                    basePath,
                    html,
                  );

                  delete bundle[chunkId];
                } else {
                  this.error(
                    `Marko template had unexpected output from vite, ${fileName}`,
                  );
                }
              }
            }

            appended = `\n;var __MARKO_MANIFEST__=${JSON.stringify(
              clientManifest,
            )};\n`;
          }

          let build: string | undefined;
          if (opts.patches) {
            // The build's id is a hash of what its pages run (every output
            // file but maps, by name) and the server templates whose shells
            // they hold, so equal builds share it.
            const hash = crypto.createHash("sha256");
            hash.update(serverManifest.patchTemplates || "");
            for (const fileName of Object.keys(bundle).sort()) {
              const file = bundle[fileName];
              if (!fileName.endsWith(".map")) {
                hash.update(fileName + "\0");
                hash.update(file.type === "chunk" ? file.code : file.source);
              }
            }
            build = hash.digest("base64url").slice(0, 8);
          }

          for (const fileName of serverManifest.chunksNeedingAssets) {
            if (build) {
              // The id replaces its same-length placeholder in place, so the
              // chunk's source map holds.
              const code = await fs.promises.readFile(fileName, "utf8");
              await fs.promises.writeFile(
                fileName,
                code.replace(patchBuildPlaceholder, build) + appended,
              );
            } else if (appended) {
              await fs.promises.appendFile(fileName, appended);
            }
          }
        }
      },
    },
  ];
}

function isMarkoFile(id: string) {
  return id.endsWith(markoExt);
}

/**
 * Collects the css output files reachable from the chunk for the given
 * module id, following both static and dynamic imports.
 */
function collectCssFiles(
  bundle: vite.Rollup.OutputBundle,
  facadeModuleId: string,
) {
  const css = new Set<string>();

  for (const fileName in bundle) {
    const chunk = bundle[fileName];
    if (chunk.type === "chunk" && chunk.facadeModuleId === facadeModuleId) {
      const seen = new Set<string>();
      const visit = (chunkFileName: string) => {
        if (seen.has(chunkFileName)) return;
        seen.add(chunkFileName);
        const chunk = bundle[chunkFileName];
        if (chunk?.type === "chunk") {
          if (chunk.viteMetadata) {
            for (const cssFileName of chunk.viteMetadata.importedCss) {
              css.add(cssFileName);
            }
          }
          for (const imported of chunk.imports) visit(imported);
          for (const imported of chunk.dynamicImports) visit(imported);
        }
      };
      visit(chunk.fileName);
      break;
    }
  }

  return css;
}

function toLoadHTMLChunkId(relativeFileName: string) {
  return relativeFileName.slice(0, -markoExt.length) + loadEntryExt + htmlExt;
}

function getMarkoFileInfo(id: string) {
  if (id.endsWith(serverEntryExt)) {
    return {
      kind: InternalFileKind.serverEntry,
      sourceId: `${id.slice(0, -serverEntryExt.length)}${markoExt}`,
    } as const;
  }

  if (id.endsWith(clientEntryExt)) {
    return {
      kind: InternalFileKind.clientEntry,
      sourceId: `${id.slice(0, -clientEntryExt.length)}${markoExt}`,
    } as const;
  }

  if (id.endsWith(loadEntryExt)) {
    return {
      kind: InternalFileKind.loadEntry,
      sourceId: `${id.slice(0, -loadEntryExt.length)}${markoExt}`,
    } as const;
  }

  const virtualMatch = virtualFileReg.exec(id);
  if (virtualMatch) {
    return {
      kind: InternalFileKind.virtual,
      sourceId: virtualMatch[1],
      virtualSuffix: virtualMatch[2],
    } as const;
  }
}

function toMarkoFileId(
  id: string,
  info: NonNullable<ReturnType<typeof getMarkoFileInfo>>,
) {
  switch (info.kind) {
    case InternalFileKind.serverEntry:
      return toServerEntryId(id);
    case InternalFileKind.clientEntry:
      return toClientEntryId(id);
    case InternalFileKind.loadEntry:
      return toLoadEntryId(id);
    case InternalFileKind.virtual:
      return `${id}${virtualFileInfix}${info.virtualSuffix}`;
  }
}

function toServerEntryId(id: string) {
  return id.slice(0, -markoExt.length) + serverEntryExt;
}

function toClientEntryId(id: string) {
  return id.slice(0, -markoExt.length) + clientEntryExt;
}

function toLoadEntryId(id: string) {
  return id.slice(0, -markoExt.length) + loadEntryExt;
}

function toEntryId(id: string) {
  const lastSepIndex = id.lastIndexOf(POSIX_SEP);
  let name = id.slice(lastSepIndex + 1, id.indexOf(".", lastSepIndex));

  if (name === "index" || name === "template") {
    name = id.slice(
      id.lastIndexOf(POSIX_SEP, lastSepIndex - 1) + 1,
      lastSepIndex,
    );
  }

  return `${name}_${crypto
    .createHash("shake256", TEMPLATE_ID_HASH_OPTS)
    .update(id)
    .digest("base64url")}`;
}

function fileNameToURL(fileName: string, root: string) {
  const relativeURL = normalizePath(path.relative(root, fileName));
  if (relativeURL[0] === ".") {
    throw new Error(
      "@marko/vite: Entry templates must exist under the current root directory.",
    );
  }

  return `/${relativeURL}`;
}

function isEmpty(obj: unknown) {
  for (const _ in obj as Record<string, unknown>) {
    return false;
  }

  return true;
}

function getKnownTemplates(cwd: string) {
  let knownTemplates = optimizeKnownTemplatesForRoot.get(cwd);
  if (!knownTemplates) {
    // A template's id is its place in the list, so the order must not depend
    // on how the file system lists a directory.
    optimizeKnownTemplatesForRoot.set(
      cwd,
      (knownTemplates = glob
        .globSync(["**/*.marko", "**/node_modules/.marko/**/*.marko"], {
          cwd,
          absolute: true,
          // The node_modules pattern forces the walk into package trees, and
          // pnpm layouts link those as cyclic symlink graphs — following the
          // links walks forever and OOMs the build.
          followSymbolicLinks: false,
          ignore: [
            "**/*.d.marko",
            "**/*build*/**",
            "**/*coverage*/**",
            "**/*example*/**",
            "**/*fixture*/**",
            "**/*snapshot*/**",
            "**/*stories*/**",
            "**/*test*/**",
          ],
        })
        .sort()),
    );
  }
  return knownTemplates;
}

function stripSourceRoot(map: any) {
  if (map && map.sourceRoot) {
    // Always strip the sourceRoot path since otherwise file system information
    // is sent to the browser.
    // Without `sourceRoot` everything implicitly becomes relative to the project root.
    map.sourceRoot = undefined;
  }
  return map;
}
