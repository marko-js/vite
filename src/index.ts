import {
  CompileError,
  type CompileOptions,
  Compiler,
  type CompileResult,
  type CompilerOptions,
  type Dependencies,
  forEachDependency,
  isVirtualFile,
  resolveVirtualFile,
  type SourceMap,
} from "@marko/compiler/core";
import { getInstallStatePaths, type Lookup } from "@marko/compiler/project";
import crypto from "crypto";
import glob from "fast-glob";
import fs from "fs";
import path from "path";
import { relativeImportPath } from "relative-import-path";
import type * as vite from "vite";
import type {} from "vitest/config";
import type { InlineConfig, Vitest } from "vitest/node";

import createCjsInteropTranslate, {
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
} from "./link-assets";
import {
  generateInputDoc,
  generateLinkAssetsManifest,
  type LinkAssetsDocManifest,
} from "./manifest-generator";
import { normalizePath, POSIX_SEP } from "./normalize-path";
import {
  getPatchClientRuntime,
  getPatchServerRuntime,
  patchImportId,
  patchRuntimeId,
} from "./patch-runtime";
import { cleanUrl, hasOpaqueQuery } from "./query";
import relativeAssetsTransform from "./relative-assets-transform";
import { isCJSModule, resolveTag } from "./resolve";
import createOptimizer from "./rolldown-plugin";
import { createScanner } from "./scan";
import { VirtualFiles } from "./virtual-files";

const quotedTagReg = /["'`]<[^>\s"'`]+>["'`]/;

export interface Options {
  // Sets a custom runtimeId to avoid conflicts with multiple copies of Marko on the same page.
  runtimeId?: string;
  // Overrides the Marko translator being used.
  translator?: string;
  // If set, will use the provided string as a variable name and prefix all assets paths with that variable.
  basePathVar?: string;
  /** Select page templates by resolved filename and importing module. */
  isEntry?: (filename: string, importer: string) => boolean;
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
}

interface ClientManifest {
  [id: string]: LinkAssetsDocManifest;
}

interface ServerManifest {
  client: vite.BuildEnvironment;
  servers: vite.BuildEnvironment[];
  hasClientInput: boolean;
  injectedInput: vite.Rolldown.InputOptions["input"];
  // Vite's isBuilt stays true across calls to builder.buildApp().
  built: Set<string>;
  entries: {
    [entryId: string]: string;
  };
  loadEntries?: {
    [entryId: string]: string;
  };
  /** Server chunks that read what the browser build makes: its manifest, and a `patches` build's id. */
  chunksNeedingAssets: { file: string; sourceMapComment: string }[];
  /** A `patches` build's server templates, by root relative id, which its id covers: a page holds their shells. */
  patchTemplates: Map<string, string>;
  ssrAssetIds: Set<string>;
}

const importTagReg = /^<([^>]+)>$/;
// Styles Vite's `assetsInclude` skips (it handles css/preprocessors itself),
// plus zero-runtime stylesheet modules (`*.css.ts`, vanilla-extract and
// friends) -- those look pure, exporting only class name strings, but compiling
// one is what emits its stylesheet.
const styleImportReg =
  /\.(?:css(?:\.[cm]?[jt]s)?|less|s[ac]ss|styl(?:us)?|pcss|postcss)(?:\?|$)/i;
const nodeModulesReg = /[\\/]node_modules(?:[\\/]|$)/;
const noClientAssetsRuntimeId = "\0no_client_bundles.mjs";
const markoExt = ".marko";
const htmlExt = ".html";
const clientEntryExt = ".client-entry.marko";
const serverEntryExt = ".server-entry.marko";
const loadEntryExt = ".load-entry.marko";
const loadEntryHtmlExt = loadEntryExt + htmlExt;
// The id the plugin's own taglib is given to the compiler under.
const taglibId = "@marko/vite/marko.json";

function noop(): undefined {}

export default function markoPlugin(opts: Options = {}): vite.Plugin[] {
  let linkDev = false;
  let runtimeId: string | undefined;
  let basePathVar: string | undefined;
  // The plugin's compiler, whose template analysis its environments share, made
  // anew with each config.
  let compiler: Compiler;
  let compilerOptions: CompilerOptions;
  let standaloneCompiler: Compiler | undefined;
  // A `patches` dev server's build id (one per session); a build's is a hash
  // of the browser build, written into the server chunks that read it.
  let devPatchBuild: string | undefined;
  // The html documents a linked browser build takes as its inputs, by id: one
  // per page and one per lazily loaded template, which load its browser entry.
  const htmlInputs = new Map<string, string>();
  const ssrTransformCache = new WeakMap<vite.EnvironmentModuleNode, string>();

  const optimizers = new Map<string, ReturnType<typeof createOptimizer>>();
  const environments = new Map<string, VirtualFiles>();
  function filesFor(name: string) {
    let files = environments.get(name);
    if (!files) environments.set(name, (files = new VirtualFiles()));
    return files;
  }
  let scanner: ReturnType<typeof createScanner>;
  // Whether templates compile with the hot-reload runtime (Class API), as the
  // dev server's do; the dependency optimizer's never do.
  let hot = false;

  let root: string;
  let rootResolveFile: string;

  // Warning diagnostics print once per file+source version (the html and dom
  // compiles of the same source share one print; edits reprint).
  const printedWarnings = new Map<
    string,
    { source: string; labels: Set<string> }
  >();

  // Records the browser entries a compile needs.
  function onCompiled(result: CompileResult) {
    for (const entry of result.entries) {
      // A page's client entry is read from the server entry's own result.
      if (entry.kind !== "load") continue;
      const file = normalizePath(entry.file);
      if (isBuild) {
        if (serverManifest) {
          (serverManifest.loadEntries ??= {})[entry.id] = normalizePath(
            path.relative(root, file),
          );
        }
      } else if (devServer && !loadAssetIds.has(file)) {
        loadAssetIds.set(file, entry.id);
        // The template may have already been transformed before it was
        // known to be lazily loaded. Re-transform it so its compiled output
        // includes the dev asset registration.
        for (const name in devServer.environments) {
          const { config, moduleGraph } = devServer.environments[name];
          if (config.consumer !== "server") continue;
          const mods = moduleGraph.getModulesByFile(file);
          if (mods) for (const mod of mods) moduleGraph.invalidateModule(mod);
        }
      }
    }
  }

  // Surfaces warning diagnostics and reshapes errors for `id`.
  async function compileAndReportWarnings(
    ctx: vite.Rolldown.PluginContext,
    id: string,
    filename: string,
    options: CompileOptions,
  ) {
    let result: CompileResult;
    try {
      // Class entries must include the same eager children as their hot templates.
      result = await compiler.compile(filename, { ...options, hot });
    } catch (err) {
      // What a failed compile read is watched too, so eg adding a tag it
      // names compiles it again.
      if (err instanceof CompileError && err.dependencies) {
        watchDependencies(ctx, err.dependencies);
      }
      throw toBundlerError(err, id);
    }
    const { source = "" } = options;
    let printed = printedWarnings.get(filename);
    if (printed && printed.source !== source) {
      printedWarnings.delete(filename);
      printed = undefined;
    }
    for (const diag of result.diagnostics) {
      if (diag.type === "warning" && !printed?.labels.has(diag.label)) {
        if (!printed)
          printedWarnings.set(
            filename,
            (printed = { source, labels: new Set() }),
          );
        printed.labels.add(diag.label);
        const loc = diag.loc ? `:${diag.loc.start.line}` : "";
        console.warn(
          `[marko] warning: ${path.relative(root, diag.file)}${loc} ${diag.label}`,
        );
      }
    }
    filesFor(ctx.environment.name).publish(id, result.files);
    onCompiled(result);
    watchDependencies(ctx, result.dependencies);
    return result;
  }

  // Watches what a compile read, each layer of `dependencies` once. The dev
  // server watches its root, so a path outside it, or in a `node_modules`
  // folder (which Vite ignores unless `server.watch.ignored` negates that), is
  // added to its watcher; `vite build --watch` watches every path, so a change
  // to one builds again (see `watchChange`). That takes in the directories a
  // compile listed, as Rolldown sees no file added to one it is not given, so
  // any file added to or changed in one builds again, though nothing read it.
  function watchDependencies(
    ctx: vite.Rolldown.PluginContext,
    dependencies: Dependencies,
  ) {
    if (devServer) {
      forEachDependency(
        dependencies,
        (dep) => {
          if (
            !normalizePath(dep).startsWith(devRoot) ||
            nodeModulesReg.test(dep)
          ) {
            devServer.watcher.add(dep);
          }
        },
        watchedDependencies,
      );
    } else if (ctx.meta.watchMode) {
      forEachDependency(
        dependencies,
        (dep) => ctx.addWatchFile(dep),
        buildWatchedDependencies.get(ctx.environment.name),
      );
    }
  }

  // The root's `index.html`, normalized. Vite resolves an import with no
  // importer from it (with backslashes on Windows), which no page imports.
  let devEntryFile: string;
  let linkAssetsRuntimeCode: string;
  // Vite's asset matcher (set in `configResolved`); excludes css, so
  // `isSideEffectFile` adds styles + `.marko`.
  let viteAssetsInclude: (file: string) => boolean = () => false;
  let isTest = false;
  let isVitest = false;
  let isBuild = false;
  let devServer: vite.ViteDevServer;
  let installPaths: string[] | undefined;
  let clientDepsReady: Promise<void> | undefined;
  // The dev server's root, with a trailing `/`.
  let devRoot: string;
  let serverManifest: ServerManifest | undefined;
  // Each load entry's stylesheets, read before vite's css plugin prunes a
  // chunk that ended up pure css: it folds such a chunk's css into its
  // static importers and deletes it, but a load entry reaches its template
  // through a dynamic import, which keeps only the pruned chunk's name.
  let loadEntryCss: Map<string, Set<string>> | undefined;
  let basePath = "/";
  let assetsDir = "";

  function trimAssetsDir(fileName: string) {
    return fileName.startsWith(assetsDir)
      ? fileName.slice(assetsDir.length)
      : fileName;
  }

  const renderBuiltUrl: NonNullable<
    vite.UserConfig["experimental"]
  >["renderBuiltUrl"] = (fileName, { hostId, hostType, ssr }) => {
    if (hostType === "html")
      return htmlInputs.has(normalizePath(path.resolve(root, hostId)))
        ? trimAssetsDir(fileName)
        : undefined;
    // User client entries can run without a Marko page setting the public path.
    if (
      hostType !== "js" ||
      (!ssr && (!serverManifest || serverManifest.hasClientInput))
    )
      return { relative: true };
    const base = ssr ? basePathVar : runtimeId ? "$mbp_" + runtimeId : "$mbp";
    return { runtime: `${base}+${JSON.stringify(trimAssetsDir(fileName))}` };
  };

  let checkIsEntry: Options["isEntry"];

  const loadAssetIds = new Map<string, string>();
  const cachedSources = new Map<string, string>();
  // Templates `compiler.project.invalidate` gave for a changed file, by environment,
  // for its next `hotUpdate` to update with the change.
  const staleTemplates = new Map<string, Set<string>>();
  // What compiles read that is watched: per dev server, or per build of an
  // environment in `vite build --watch` (where each build watches anew).
  let watchedDependencies = new WeakSet<Dependencies>();
  const buildWatchedDependencies = new Map<string, WeakSet<Dependencies>>();
  const keepSideEffects = new Set<string>();
  const pruneCandidates = new Set<string>();
  // Kept purely by path: a `.marko` file, a style (or stylesheet module), or a
  // Vite asset. A file a template extracted is judged by its own name.
  const isSideEffectFile = (id: string) => {
    const file =
      resolveVirtualFile(id, rootResolveFile)?.filename ?? cleanUrl(id);
    return (
      isMarkoFile(file) || styleImportReg.test(file) || viteAssetsInclude(file)
    );
  };

  // Only Vite's main client receives the server pages as its inputs. Other
  // browser environments (e.g. a worker) keep their own entry points.
  function isLinkedClient(env: vite.Environment) {
    return env === serverManifest?.client;
  }

  function clearLink() {
    if (serverManifest?.injectedInput) {
      const options = serverManifest.client.config.build.rolldownOptions;
      if (options.input === serverManifest.injectedInput) delete options.input;
    }
    standaloneCompiler = undefined;
    serverManifest = undefined;
    cachedSources.clear();
    htmlInputs.clear();
    keepSideEffects.clear();
    pruneCandidates.clear();
  }

  let testWatcher: vite.FSWatcher | undefined;
  let onTestFileChange: Vitest["watcher"]["onFileChange"];
  const tagImporters = new Map<string, Lookup>();

  async function invalidate(id: string) {
    if (!isBuild) cachedSources.delete(id);
    // The template that changed, and those whose compile read the path
    // (eg a tag it uses or looked for, a `marko.json`, a style file beside
    // it): each updates as if it changed. Nothing else is stale.
    const stale = await compiler.project.invalidate(id);
    if (isBuild || !devServer) return;
    if (testWatcher) {
      for (const [importer, lookup] of tagImporters) {
        if (lookup !== compiler.project.lookup(path.dirname(importer))) {
          tagImporters.delete(importer);
          onTestFileChange(importer);
        }
      }
    }
    if (!stale.length) return;

    const { environments } = devServer;
    const hmr = !testWatcher && devServer.config.server.hmr !== false;
    for (const filename of stale) {
      const template = normalizePath(filename);
      scanner.invalidate(template);
      const ids = templateIds(template);
      // Without HMR the next request transforms them again.
      for (const name in environments) {
        const { moduleGraph } = environments[name];
        const files = filesFor(name);
        // Scanned templates may have no graph node yet. Invalidate
        // producers by template, never by the owner of an imported file.
        for (const producer of ids) {
          const batch = files.invalidate(producer);
          if (batch)
            for (const file of batch) {
              const child = moduleGraph.getModuleById(normalizePath(file.id));
              if (child) moduleGraph.invalidateModule(child);
            }
        }
        forEachTemplateModule(moduleGraph, ids, (mod) =>
          moduleGraph.invalidateModule(mod),
        );
        if (hmr) {
          let templates = staleTemplates.get(name);
          if (!templates) staleTemplates.set(name, (templates = new Set()));
          templates.add(template);
        }
      }
      if (testWatcher && template !== id) onTestFileChange(template);
    }
  }

  async function getOptimizedFile(name: string, id: string) {
    const file = (await optimizers.get(name)?.getFiles())?.get(id);
    if (file || name === "client") return file;
    return (await optimizers.get("client")?.getFiles())?.get(id);
  }

  function recordSideEffect(resolved: vite.Rolldown.ResolvedId | null) {
    if (resolved && !resolved.external) keepSideEffects.add(resolved.id);
  }

  return [
    {
      name: "marko-vite:pre",
      enforce: "pre", // Must be pre to allow us to resolve assets before vite.
      sharedDuringBuild: true,
      configureVitest({ vitest, project, defineCacheKeyGenerator }) {
        // Vitest leaves most packages to Node. In jsdom and happy-dom projects,
        // let it pick the browser builds of what they load.
        const test = project.config;
        if (!test.browser.enabled && test.environment.includes("dom"))
          test.execArgv = [...test.execArgv, "-C", "browser"];

        // Only the root server watches files, even for projects that compile
        // their templates on a separate Vite server. Projects that share a
        // server each call this hook.
        if (vitest.config.watch && testWatcher !== vitest.vite.watcher) {
          testWatcher = vitest.vite.watcher;
          onTestFileChange = vitest.watcher.onFileChange;
          if (testWatcher !== devServer?.watcher) {
            testWatcher.add((installPaths ??= getDevInstallPaths(root)));
          }
          testWatcher.on("all", (_, file) => invalidate(normalizePath(file)));
        }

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
        if (!serverManifest?.loadEntries || !isLinkedClient(this.environment))
          return;
        loadEntryCss = new Map();
        for (const fileName in bundle) {
          const chunk = bundle[fileName];
          if (
            chunk.type === "chunk" &&
            chunk.facadeModuleId?.endsWith(loadEntryHtmlExt)
          ) {
            const id = normalizePath(path.relative(root, chunk.facadeModuleId));
            if (!loadEntryCss.has(id))
              loadEntryCss.set(id, collectCssFiles(bundle, fileName));
          }
        }
      },
      buildApp: {
        order: "pre",
        async handler({ environments }) {
          clearLink();
          const { client } = environments;
          if (!client || client.config.build.lib) return;
          const servers = Object.values(environments).filter(hasServerEntry);
          if (!servers.length) return;
          if (
            client.config.build.watch ||
            servers.some((env) => env.config.build.watch)
          )
            throw new Error(
              "Linked Marko builds cannot use --watch. Use the Vite dev server for live updates.",
            );

          // A shared `build.ssr` path would replace the client's own input.
          if (typeof client.config.build.ssr === "string")
            client.config.build.ssr = false;

          // Some builders only check rolldownOptions.input and index.html
          // before deciding whether to build the client.
          const options = client.config.build.rolldownOptions;
          const injectedInput =
            options.input == null && !fs.existsSync(devEntryFile)
              ? (client.config.input ?? noClientAssetsRuntimeId)
              : undefined;
          if (injectedInput) options.input = injectedInput;
          serverManifest = {
            client,
            servers,
            hasClientInput: injectedInput !== noClientAssetsRuntimeId,
            injectedInput,
            built: new Set(),
            entries: {},
            chunksNeedingAssets: [],
            patchTemplates: new Map(),
            ssrAssetIds: new Set(),
          };
          compiler = new Compiler({
            ...compilerOptions,
            linkAssets: linkAssetsRuntimeId,
            optimize: compilerOptions.optimize && {
              knownTemplates: getKnownTemplates(root),
            },
          });
        },
      },
      config(config, env) {
        let optimize = env.mode === "production";
        // A custom --mode still runs Vitest. process.env.VITEST would also
        // match ordinary Vite servers a test starts itself.
        isVitest = !!config.plugins?.some(isVitestPlugin);
        isTest = isVitest || env.mode === "test";
        isBuild = env.command === "build";

        if ("MARKO_DEBUG" in process.env) {
          optimize =
            process.env.MARKO_DEBUG === "false" ||
            process.env.MARKO_DEBUG === "0";
        } else {
          process.env.MARKO_DEBUG = optimize ? "false" : "true";
        }

        // Read here, not when the plugin is made: a plugin wrapping this one
        // (eg `@marko/run`) sets them in its own `config` hook.
        runtimeId = opts.runtimeId;
        basePathVar = opts.basePathVar;
        checkIsEntry = opts.isEntry;
        if ("BASE_URL" in process.env && config.base == null) {
          config.base = process.env.BASE_URL;
        }

        // As Vite resolves it: `vite build app` gives `config.root` as typed.
        // Vitest moves it to `test.root` after this hook.
        root = normalizePath(
          path.resolve((isVitest && config.test?.root) || config.root || ""),
        );
        rootResolveFile = path.join(root, "_.js");
        installPaths =
          isBuild || config.server?.watch === null
            ? undefined
            : getDevInstallPaths(root);
        hot = !isBuild && !isTest;
        clearLink();
        environments.clear();
        optimizers.clear();
        printedWarnings.clear();
        loadAssetIds.clear();
        devPatchBuild = isBuild ? undefined : Date.now().toString(36);
        compilerOptions = {
          root,
          translator: opts.translator,
          optimize,
          runtimeId,
          sourceMaps: true,
          // Only a compiler with patch support has the option.
          ...(opts.patches && { patches: true }),
          taglibs: [
            [
              taglibId,
              {
                translate: createCjsInteropTranslate(
                  // In dev, relative imports are left for Vite to interop.
                  isBuild || isTest
                    ? undefined
                    : (request) => !/^\./.test(request),
                ),
                transform: globImportTransformer,
                "<*>": { transformer: relativeAssetsTransform },
              },
            ],
          ],
        };
        const test: (InlineConfig & { benchmarkOnly?: boolean }) | undefined =
          isVitest ? config.test : undefined;
        devEntryFile = normalizePath(path.join(root, "index.html"));
        linkAssetsRuntimeCode = getLinkAssetsRuntime({
          isBuild,
          basePathVar,
          runtimeId,
        });
        if (basePathVar && config.experimental?.renderBuiltUrl) {
          throw new Error(
            "Cannot use @marko/vite `basePathVar` with Vite's `renderBuiltUrl` option.",
          );
        }

        return {
          experimental: basePathVar ? { renderBuiltUrl } : undefined,
          test: test && {
            // `vitest bench` skips our cache keys (see `configureVitest`), so it
            // would reuse a template compiled against an old version of its
            // child tags. Remove once
            // https://github.com/vitest-dev/vitest/issues/12154 is fixed in
            // every Vitest version we support.
            fsModuleCache: test.benchmarkOnly ? false : undefined,
          },
          // Vite ignores node_modules even for explicitly watched files. Allow
          // only the package manager records that report a finished install.
          server: installPaths
            ? {
                watch: {
                  ignored: installPaths
                    .filter((file) => nodeModulesReg.test(file))
                    // Windows normalizes !C:/... to ./!C:/..., which makes
                    // Chokidar ignore every file except this one.
                    .map(
                      (file) =>
                        "!" + glob.escapePath(file).replace(/^[a-z]:\//i, "*/"),
                    ),
                },
              }
            : undefined,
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
        const isSSR = config.consumer
          ? config.consumer === "server"
          : name !== "client";

        // Client templates compile to DOM output, so their dependencies need
        // browser builds. Vitest gives the client node conditions in jsdom and
        // happy-dom projects.
        const conditions = config.resolve?.conditions;
        const resolve: vite.EnvironmentOptions["resolve"] = {
          noExternal: isSSR ? [/\.marko$/] : undefined,
          conditions:
            isTest &&
            name === "client" &&
            conditions &&
            !conditions.includes("browser")
              ? ["browser"]
              : undefined,
        };
        if (!isBuild) {
          return {
            resolve,
            optimizeDeps: {
              extensions: [".marko"],
              entries:
                isTest || config.optimizeDeps?.entries != null
                  ? undefined
                  : [
                      "**/*.marko",
                      "!**/__snapshots__/**",
                      "!**/__tests__/**",
                      "!**/coverage/**",
                    ],
            },
          };
        }

        const options = config.build?.rolldownOptions;
        const defaults: vite.BuildOptions["rolldownOptions"] = {};
        if (!options?.output) {
          defaults.output = {
            chunkFileNames: isSSR
              ? "_[hash].js"
              : `${config.build?.assetsDir?.replace(/[/\\]$/, "") ?? "assets"}/_[hash].js`,
          };
        }
        return { resolve, build: { rolldownOptions: defaults } };
      },
      configResolved(config) {
        basePath = config.base;
        if (basePathVar) {
          // Vite reloads the config file per environment. Use the shared plugin's page and asset paths.
          config.experimental.renderBuiltUrl = renderBuiltUrl;
          const dir = config.environments.client.build.assetsDir;
          assetsDir = dir && normalizePath(dir).replace(/\/?$/, "/");
        }
        viteAssetsInclude = config.assetsInclude;
        linkDev = hot && !config.environments.client.build.lib;
        if (!isBuild) {
          compilerOptions.linkAssets = linkDev
            ? linkAssetsRuntimeId
            : undefined;
          compiler = new Compiler(compilerOptions);
          scanner = createScanner(compiler.project);

          for (const name in config.environments) {
            const { consumer, optimizeDeps } = config.environments[name];
            if (optimizeDeps.noDiscovery && !optimizeDeps.include?.length)
              continue;

            const output = consumer === "server" ? "html" : "dom";
            const optimizer = createOptimizer(
              compiler,
              output,
              () => devServer?.environments[name]?.depsOptimizer?.metadata,
              scanner.scan,
              onCompiled,
            );
            optimizers.set(name, optimizer);
            const options = (optimizeDeps.rolldownOptions ??= {});
            options.plugins = options.plugins
              ? [options.plugins, ...optimizer.plugins]
              : optimizer.plugins;
            // Scans compile without `hot`, so they miss the hot reload runtime.
            // A server that only bundles its `include` keeps Marko external.
            if (output === "dom" || !optimizeDeps.noDiscovery) {
              const runtime = compiler.getRuntimeEntryFiles(output);
              optimizeDeps.include =
                optimizeDeps.include?.concat(runtime) ?? runtime;
            }
          }
          return;
        }

        // Directory watches for tag discovery can see writes by any build,
        // including server and client builds triggering one another.
        let outputs: Set<string> | undefined;
        for (const name in config.environments) {
          const { watch } = config.environments[name].build;
          if (!watch) continue;
          if (!outputs) {
            outputs = new Set();
            for (const { build } of Object.values(config.environments)) {
              const output = normalizePath(path.resolve(root, build.outDir));
              if (output.startsWith(root + "/")) {
                const dir = glob.escapePath(output);
                outputs.add(dir);
                outputs.add(dir + "/**");
              }
            }
          }
          const { exclude = [] } = watch;
          watch.exclude = [
            ...(Array.isArray(exclude) ? exclude : [exclude]),
            ...outputs,
          ];
        }
      },
      configureServer(_server) {
        devServer = _server;
        clientDepsReady = undefined;
        if (installPaths) devServer.watcher.add(installPaths);
        devRoot = devServer.config.root.replace(/\/?$/, POSIX_SEP);
        staleTemplates.clear();
        watchedDependencies = new WeakSet();
      },

      async hotUpdate(ctx) {
        // Whether the browser has the template's own module, rather than
        // only the files extracted from it, which Vite keeps under its file.
        const hasClientTemplateModule = (template: string) => {
          const mods =
            devServer.environments.client.moduleGraph.getModulesByFile(
              template,
            );
          if (mods) {
            for (const mod of mods) {
              if (!isVirtualFile(mod.id!)) return true;
            }
          }
          return false;
        };

        const { moduleGraph, name } = this.environment;
        let modules: Set<vite.EnvironmentModuleNode> | undefined;
        // The changed template, and those whose compile read the change.
        const templates = staleTemplates.get(name);
        if (templates) {
          staleTemplates.delete(name);
          for (const template of templates) {
            forEachTemplateModule(moduleGraph, templateIds(template), (mod) => {
              (modules ??= new Set(ctx.modules)).add(mod);
            });
          }
        }

        if (linkDev && this.environment.config.consumer === "server") {
          const previous = new Map<vite.EnvironmentModuleNode, string>();

          for (const mod of modules ?? ctx.modules) {
            const code = ssrTransformCache.get(mod);
            if (code !== undefined) {
              previous.set(mod, code);
            }
          }

          if (previous.size) {
            let reload = false;
            for (const [mod, prevCode] of previous) {
              await this.environment.transformRequest(mod.url);
              if (
                prevCode !== ssrTransformCache.get(mod) &&
                !hasClientTemplateModule(mod.file!)
              ) {
                reload = true;
              }
            }

            if (reload) {
              devServer.environments.client.hot.send({ type: "full-reload" });
            }
          }
        }

        if (modules && modules.size !== ctx.modules.length) {
          return [...modules];
        }
      },

      buildStart() {
        if (!isBuild) return;
        environments.delete(this.environment.name);
        if (this.meta.watchMode) {
          installPaths ??= getInstallStatePaths(root).map(normalizePath);
          for (const file of installPaths) this.addWatchFile(file);
          buildWatchedDependencies.set(this.environment.name, new WeakSet());
        }
      },

      watchChange(id) {
        if (!testWatcher) return invalidate(id);
      },

      closeBundle() {
        serverManifest?.built.add(this.environment.name);
      },

      options(inputOptions) {
        if (!isBuild) return;
        if (!serverManifest) {
          if (opts.patches && this.environment.config.consumer === "server") {
            this.error(
              "The `patches` option needs the server and browser built together. The build id is a hash of the browser build, so servers built alone would all get the same id and accept each other's pages. Use `vite build --app` or `builder.buildApp()`.",
            );
          }
          compiler = standaloneCompiler ??= new Compiler(compilerOptions);
          return;
        }
        if (!isLinkedClient(this.environment)) return;
        const { built, servers } = serverManifest;
        if (
          !serverManifest.hasClientInput &&
          !servers.some((server) => built.has(server.name))
        )
          this.error("Build a server environment before the linked client.");
        keepSideEffects.clear();
        pruneCandidates.clear();
        const treeshake = inputOptions.treeshake;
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
          inputOptions.treeshake = {
            ...(typeof treeshake === "object" ? treeshake : undefined),
            moduleSideEffects: (id, external) => {
              const userValue = userModuleSideEffects?.(id, external);
              if (userValue != null) return userValue;
              // Defer pruning so reachable modules keep their package's sideEffects.
              if (!external && !isSideEffectFile(id)) pruneCandidates.add(id);
            },
          };
        }
        htmlInputs.clear();
        const { entries, loadEntries } = serverManifest;
        for (const id in entries) {
          const file = normalizePath(path.join(root, entries[id]));
          htmlInputs.set(
            file + htmlExt,
            generateInputDoc(toClientEntryId(file)),
          );
        }
        for (const id in loadEntries) {
          const file = toLoadEntryId(
            normalizePath(path.join(root, loadEntries[id])),
          );
          htmlInputs.set(file + htmlExt, generateInputDoc(file));
        }
        if (!htmlInputs.size) return;
        // Pages finish compiling in any order, and file names depend on this one.
        const htmlIds = [...htmlInputs.keys()].sort();
        const { input } = inputOptions;
        if (!input || input === noClientAssetsRuntimeId) {
          inputOptions.input = htmlIds;
        } else if (typeof input === "string") {
          inputOptions.input = [input, ...htmlIds];
        } else if (Array.isArray(input)) {
          inputOptions.input = [...input, ...htmlIds];
        } else {
          const entries = { ...input };
          let index = 0;
          for (const id of htmlIds) {
            const name = path.basename(id, htmlExt);
            let key = name;
            while (key in entries) key = name + "-" + ++index;
            entries[key] = id;
          }
          inputOptions.input = entries;
        }
      },
      buildEnd(error) {
        if (error || !isLinkedClient(this.environment) || !pruneCandidates.size)
          return;

        // Reading module info copies the dependency lists. Reuse them when
        // we already scanned for client entries, including plugin-emitted ones.
        let modules: Map<string, vite.Rolldown.ModuleInfo> | undefined;
        if (serverManifest?.hasClientInput) {
          modules = new Map();
          for (const id of this.getModuleIds()) {
            const info = this.getModuleInfo(id);
            if (!info) continue;
            modules.set(id, info);
            if (info.isEntry && !htmlInputs.has(id)) keepSideEffects.add(id);
          }
        }

        // A named import can reach a module before a bare import does. Walk
        // the complete graph from user entries and explicit template imports.
        // Set iteration visits each added dependency once, including in cycles.
        for (const id of keepSideEffects) {
          pruneCandidates.delete(id);
          if (isVirtualFile(id) || isSideEffectFile(id)) continue;
          const info = modules ? modules.get(id) : this.getModuleInfo(id);
          if (!info) continue;
          for (const child of info.importedIds) keepSideEffects.add(child);
          for (const child of info.dynamicallyImportedIds)
            keepSideEffects.add(child);
        }

        for (const id of pruneCandidates) {
          const info = modules ? modules.get(id) : this.getModuleInfo(id);
          if (info?.moduleSideEffects === true) info.moduleSideEffects = false;
        }
      },
      async resolveId(importee, importer, importOpts) {
        const ssr = this.environment.config.consumer === "server";
        switch (importee) {
          case cjsInteropHelpersId:
          case linkAssetsRuntimeId:
          case noClientAssetsRuntimeId:
            return importee;
          case patchImportId:
            if (!opts.patches) {
              this.error(
                `"${patchImportId}" serves the \`patches\` option, which this build does not enable.`,
              );
            }
            return patchRuntimeId;
        }

        if (htmlInputs.has(importee)) {
          return importee;
        }

        if (devServer && importee.includes(".marko-virtual.")) {
          const { name } = this.environment;
          if (await getOptimizedFile(name, cleanUrl(importee))) return importee;
          const local = normalizePath(path.join(root, importee));
          if (await getOptimizedFile(name, cleanUrl(local))) return local;
        }

        if (importer) {
          importer = cleanUrl(importer);

          // A file a template extracted, named after a template beside the
          // one importing it, which may not be on disk.
          if (importee[0] === "." && isVirtualFile(importee)) {
            return normalizePath(path.resolve(importer, "..", importee));
          }

          const tagName = importTagReg.exec(importee)?.[1];
          if (tagName) {
            const lookup = compiler.project.lookup(path.dirname(importer));
            if (testWatcher) tagImporters.set(importer, lookup);
            return resolveTag(lookup, tagName);
          }
        }

        const info = getMarkoFileInfo(importee);
        if (
          info ||
          (ssr &&
            (linkDev || serverManifest) &&
            importer &&
            importer[0] !== "\0" &&
            normalizePath(importer) !== devEntryFile &&
            !("scan" in importOpts && importOpts.scan) &&
            isMarkoFile(importee) &&
            !isMarkoFile(importer))
        ) {
          const source = info ? info.sourceId : importee;
          const resolved =
            source[0] === "."
              ? {
                  id: normalizePath(
                    importer
                      ? path.resolve(importer, "..", source)
                      : path.resolve(root, source),
                  ),
                }
              : await this.resolve(source, importer, importOpts);
          if (resolved) {
            const file = cleanUrl(resolved.id);
            if (info) resolved.id = toMarkoFileId(file, info);
            else if (checkIsEntry && !checkIsEntry(file, importer!))
              return source[0] === "." ? null : resolved;
            else resolved.id = toServerEntryId(file);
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

            return this.resolve(importee, importer);
          }
        }

        return null;
      },
      load: {
        filter: { id: /^\0|\.marko(?:-virtual\.|(?:\.html)?(?:\?|$))/ },
        async handler(rawId) {
          if (rawId.includes(".marko-virtual.")) {
            const { name } = this.environment;
            const id = cleanUrl(rawId);
            const file = await getOptimizedFile(name, id);
            if (file)
              return { code: file.code, map: stripSourceRoot(file.map) };
          }
          const virtual = resolveVirtualFile(rawId);
          if (virtual) {
            const { name } = this.environment;
            const files = filesFor(name);
            let file = files.get(virtual.id);
            if (!file && devServer) {
              const env = devServer.environments[name];
              const producers = files.producers(virtual.id);
              let refreshed = false;
              if (producers) {
                // A transform can reinsert its producer at the end of the map.
                let remaining = producers.size;
                for (const producer of producers.keys()) {
                  if (!remaining--) break;
                  const mods = env.moduleGraph.getModulesByFile(producer);
                  if (!mods) continue;
                  for (const mod of mods) {
                    if (mod.id && !isVirtualFile(mod.id)) {
                      // HMR can request CSS before its importer. Preserve the
                      // original query and upstream transforms when refreshing it.
                      await env.transformRequest(mod.url);
                      refreshed = true;
                      break;
                    }
                  }
                  file = files.get(virtual.id);
                  if (file) break;
                }
              }
              if (!file && styleImportReg.test(virtual.filename)) {
                const owner = normalizePath(virtual.owner);
                // A warm optimizer cache can reference an external style
                // before its template has been transformed in this process.
                if (
                  !refreshed &&
                  !env.moduleGraph.getModuleById(owner)?.transformResult
                ) {
                  const compiled = await compiler.compile(owner, {
                    source: cachedSources.get(owner),
                    output: "dom",
                    hot: false,
                  });
                  files.publish(owner, compiled.files);
                  file = files.get(virtual.id);
                }
                // HMR requested a stylesheet that was just removed.
                if (!file) return { code: "", map: null };
              }
            }
            if (!file)
              this.error(`@marko/vite: missing generated file ${virtual.id}`);
            return { code: file.code, map: stripSourceRoot(file.map) };
          }

          // `?raw`, `?url`, ... are vite's to serve: it must see the file as it
          // is on disk, so the marko file behind the query is left alone.
          if (hasOpaqueQuery(rawId)) return null;

          const id = cleanUrl(rawId);

          switch (id) {
            case cjsInteropHelpersId:
              return cjsInteropHelpersCode;
            case linkAssetsRuntimeId:
              return linkAssetsRuntimeCode;
            case noClientAssetsRuntimeId:
              return "NO_CLIENT_ASSETS";
            case patchRuntimeId: {
              const client = this.environment.config.consumer === "client";
              const [runtime] = compiler.getRuntimeEntryFiles(
                client ? "dom" : "html",
              );
              // A patch build's main runtime entry is its `patch` entry.
              if (!runtime.endsWith("/patch")) {
                this.error(
                  "The `patches` option needs a Marko runtime with patch support, but the installed version has no `patch` entry. Install a Marko 6 release with patch support.",
                );
              }
              if (client) return getPatchClientRuntime(runtime);
              return getPatchServerRuntime(runtime, devPatchBuild);
            }
          }

          const info = getMarkoFileInfo(id);
          if (info) {
            // Linked entries can come from a plugin, including empty templates.
            return (
              cachedSources.get(info.sourceId) ??
              (await fs.promises.readFile(info.sourceId, "utf8").catch(noop)) ??
              null
            );
          }

          return htmlInputs.get(id) ?? cachedSources.get(id) ?? null;
        },
      },
      transform: {
        filter: {
          id: {
            include: /^[^?]*\.marko(?:\?|$)/,
            exclude: /[?&]marko-virtual=/,
          },
        },
        async handler(source, rawId) {
          if (hasOpaqueQuery(rawId)) return null;
          const id = cleanUrl(rawId);
          const info = getMarkoFileInfo(id);
          const isSSR = this.environment.config.consumer === "server";
          const isClientEntry = info?.kind === InternalFileKind.clientEntry;
          const isServerEntry = info?.kind === InternalFileKind.serverEntry;
          const isLoadEntry = info?.kind === InternalFileKind.loadEntry;

          const fileName = info ? info.sourceId : id;

          if (
            isServerEntry &&
            serverManifest?.built.has(serverManifest.client.name)
          )
            this.error("Build Marko pages before the linked client.");
          if (isServerEntry || (isSSR && (linkDev || serverManifest))) {
            cachedSources.set(fileName, source);
          }

          const compiled = await compileAndReportWarnings(
            this,
            id,
            fileName,
            isSSR
              ? isServerEntry
                ? { source, entry: "server" }
                : { source, output: "html" }
              : isClientEntry
                ? { source, entry: "client" }
                : isLoadEntry
                  ? { source, entry: "load" }
                  : { source, output: "dom" },
          );

          let { code } = compiled;

          if (opts.patches && isSSR) {
            serverManifest?.patchTemplates.set(
              normalizePath(path.relative(root, id)),
              code,
            );
          }

          if (isLinkedClient(this.environment)) {
            // Only explicit side-effect imports cross the template boundary.
            let pending: Promise<void>[] | undefined;
            const record = (request: string, importer: string) => {
              if (isSideEffectFile(request)) return;
              const virtual = resolveVirtualFile(request, importer);
              if (virtual) {
                keepSideEffects.add(normalizePath(virtual.id));
                return;
              }
              (pending ??= []).push(
                this.resolve(request, importer).then(recordSideEffect),
              );
            };
            for (const request of compiled.sideEffectImports)
              record(request, fileName);
            for (const file of compiled.files) {
              if (file.sideEffectImports) {
                for (const request of file.sideEffectImports) {
                  record(request, normalizePath(file.id));
                }
              }
            }
            if (pending) await Promise.all(pending);
          }

          if (isServerEntry) {
            // The compiler generates the server entry wrapper itself and
            // reports the page's client entry, with its asset id, in the
            // compile's `entries`.
            const assetId = compiled.entries.find(
              (entry) => entry.kind === "client",
            )?.id;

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
            } else {
              // A plugin can load pages before Vite sets this up on startup.
              // Pages share the promise, as a second `init` does not wait.
              await (clientDepsReady ??=
                devServer.environments.client.depsOptimizer?.init());
              code += getRegisterAssetsCode(
                assetId,
                JSON.stringify(
                  generateLinkAssetsManifest(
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

          if (isSSR && linkDev && !info) {
            // In dev, a lazily loaded (`import ... with { load }`) template
            // registers its asset manifest as part of its own compiled output.
            // The importing page always imports it on the server before
            // rendering, so the registration runs before assets can flush.
            const loadAssetId = loadAssetIds.get(fileName);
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
              code += `\nimport "${relativeImportPath(id, assetId)}";`;
            }
          }

          if (!isTest && devServer && compiled.api !== "tags") {
            code += `\nif (import.meta.hot) import.meta.hot.accept(() => {});`;
          }

          if (
            linkDev &&
            isSSR &&
            !isServerEntry &&
            this.environment.mode === "dev"
          ) {
            const mod = this.environment.moduleGraph.getModuleById(rawId);
            if (mod) ssrTransformCache.set(mod, code);
          }

          return {
            code,
            // A generated entry has no source. A null map would name one.
            map: stripSourceRoot(compiled.map) ?? { mappings: "" },
            meta: { markoAPI: compiled.api },
          };
        },
      },
    },
    {
      name: "marko-vite:cjs",
      enforce: "pre",
      apply: "serve",
      applyToEnvironment(env) {
        return env.config.consumer === "server";
      },
      transform: {
        filter: { id: /^[^?]*\.c?js(?:\?|$)/ },
        async handler(source, rawId) {
          if (hasOpaqueQuery(rawId)) return;
          const id = cleanUrl(rawId);
          if (isCJSModule(id, rootResolveFile)) {
            try {
              return await transformCjsToEsm(source, id);
            } catch {
              return null;
            }
          }
        },
      },
    },
    {
      name: "marko-vite:post",
      apply: "build",
      enforce: "post", // Read the final HTML generated by Vite.
      sharedDuringBuild: true,
      buildApp: {
        order: "post",
        async handler(builder) {
          // Let the app or another plugin orchestrate its own builds first.
          if (!serverManifest) return;
          const { client, built } = serverManifest;
          if (built.has(client.name)) return clearLink();
          for (const env of Object.values(builder.environments)) {
            if (
              env !== client &&
              !built.has(env.name) &&
              (env.config.consumer === "client" || hasServerEntry(env))
            )
              await builder.build(env);
          }
          await builder.build(client);
          clearLink();
        },
      },
      transform: {
        filter: { id: /\.module\.[^.]+(?:\?|$)/ },
        handler() {
          if (this.environment.config.consumer === "client") {
            // The server can render class names without any client references.
            return {
              moduleSideEffects: "no-treeshake",
            };
          }
        },
      },
      async generateBundle(outputOptions, bundle, isWrite) {
        if (!serverManifest) return;
        const isSSR = this.environment.config.consumer === "server";
        if (!isSSR && !isLinkedClient(this.environment)) return;

        if (!isWrite) {
          this.error(
            `Linked builds are currently only supported when in "write" mode.`,
          );
        }

        if (isSSR) {
          const dir = outputOptions.dir
            ? path.resolve(outputOptions.dir)
            : path.resolve(outputOptions.file!, "..");

          for (const fileName in bundle) {
            const chunk = bundle[fileName];

            if (chunk.type === "chunk") {
              if (
                chunk.moduleIds.includes(linkAssetsRuntimeId) ||
                chunk.moduleIds.includes(patchRuntimeId)
              ) {
                // Wrangler looks for the source map at the end of the Worker.
                let sourceMapComment = "";
                if (outputOptions.sourcemap === true) {
                  const index = chunk.code.lastIndexOf(
                    "\n//# sourceMappingURL=",
                  );
                  if (index !== -1) {
                    sourceMapComment = chunk.code.slice(index);
                    chunk.code = chunk.code.slice(0, index);
                  }
                }
                serverManifest.chunksNeedingAssets.push({
                  file: path.resolve(dir, fileName),
                  sourceMapComment,
                });
              }
            }
          }

          for (const id of this.getModuleIds()) {
            if (
              path.isAbsolute(id) &&
              this.getModuleInfo(id)?.meta["vite:asset"]
            )
              serverManifest.ssrAssetIds.add(id);
          }
        } else {
          const clientManifest: ClientManifest = {};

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
                clientManifest[entryId] = generateLinkAssetsManifest(
                  basePath,
                  chunk.source.toString(),
                );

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
                  for (const cssFileName of loadEntryCss?.get(chunkId) || []) {
                    cssLinks += `<link rel="stylesheet" crossorigin href=${JSON.stringify(
                      basePathVar
                        ? trimAssetsDir(cssFileName)
                        : basePath + cssFileName,
                    )}>`;
                  }
                  if (cssLinks) {
                    html = html.replace("</head>", `${cssLinks}</head>`);
                  }

                  clientManifest[entryId] = generateLinkAssetsManifest(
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
          }

          // Pages compile in parallel, so entries are recorded in any order.
          let manifestStr = `\n;var __MARKO_MANIFEST__=${JSON.stringify(
            Object.fromEntries(
              Object.entries(clientManifest).sort(([a], [b]) =>
                a < b ? -1 : 1,
              ),
            ),
          )};`;
          if (opts.patches) {
            // A function hoists, so the chunk can call it as it loads.
            manifestStr += `function __MARKO_PATCH_BUILD__(){return"${getPatchBuild(serverManifest.patchTemplates, bundle)}"}`;
          }
          for (const {
            file,
            sourceMapComment,
          } of serverManifest.chunksNeedingAssets) {
            await fs.promises.appendFile(
              file,
              manifestStr + sourceMapComment + "\n",
            );
          }
        }
      },
    },
  ];
}

function hasServerEntry({ config }: vite.BuildEnvironment) {
  const { build, consumer, input } = config;
  return (
    consumer === "server" &&
    !build.lib &&
    (typeof build.ssr === "string" ||
      build.rolldownOptions.input != null ||
      input != null)
  );
}

function isMarkoFile(id: string) {
  return id.endsWith(markoExt);
}

function templateIds(template: string) {
  return [
    template,
    toServerEntryId(template),
    toClientEntryId(template),
    toLoadEntryId(template),
  ];
}

/**
 * Calls `visit` with each module of a module graph built from a template: its
 * own, its entries' and those of the files extracted from it. A file named
 * after the template is one of its modules (its file is the template's);
 * one named after another (eg the module a lazily loaded child is set up by)
 * is found among the modules the template imports.
 */
function forEachTemplateModule(
  moduleGraph: vite.EnvironmentModuleGraph,
  ids: string[],
  visit: (mod: vite.EnvironmentModuleNode) => void,
) {
  const template = ids[0];
  for (const id of ids) {
    const mods = moduleGraph.getModulesByFile(id);
    if (mods) {
      for (const mod of mods) {
        visit(mod);
        for (const imported of mod.importedModules) {
          if (
            imported.file !== template &&
            imported.id &&
            isVirtualFile(imported.id)
          ) {
            visit(imported);
          }
        }
      }
    }
  }
}

/**
 * Collects the stylesheets a load entry reaches through static and dynamic imports.
 */
function collectCssFiles(bundle: vite.Rolldown.OutputBundle, fileName: string) {
  const css = new Set<string>();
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
  visit(fileName);
  return css;
}

/**
 * A `patches` build's id: a hash of what its pages run (every output file but
 * maps) and the server templates whose shells they hold, so equal builds
 * share it.
 */
function getPatchBuild(
  templates: Map<string, string>,
  bundle: vite.Rolldown.OutputBundle,
) {
  const hash = crypto.createHash("sha256");
  for (const id of [...templates.keys()].sort()) {
    hash.update(id + "\0" + templates.get(id) + "\0");
  }
  for (const fileName in bundle) {
    const file = bundle[fileName];
    if (!fileName.endsWith(".map")) {
      hash.update(fileName + "\0");
      hash.update(file.type === "chunk" ? file.code : file.source);
    }
  }
  return hash.digest("base64url").slice(0, 8);
}

function toLoadHTMLChunkId(relativeFileName: string) {
  return relativeFileName.slice(0, -markoExt.length) + loadEntryHtmlExt;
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

function fileNameToURL(fileName: string, root: string) {
  const relativeURL = normalizePath(path.relative(root, fileName));
  if (relativeURL.startsWith("../") || path.isAbsolute(relativeURL)) {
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

// Chokidar can watch parent directories for missing files. Limit extra
// watches to existing install records. Vite watches new files in its root.
function getDevInstallPaths(root: string) {
  return getInstallStatePaths(root).filter(fs.existsSync).map(normalizePath);
}

function getKnownTemplates(cwd: string) {
  const files = glob.globSync(
    ["**/*.marko", "**/node_modules/.marko/**/*.marko"],
    {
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
    },
  );
  if (path.sep !== "/") {
    for (let i = 0; i < files.length; i++) files[i] = path.normalize(files[i]);
  }
  return files;
}

function stripSourceRoot(input: CompileResult["map"]) {
  const map: SourceMap | null =
    typeof input === "string" ? JSON.parse(input) : input;
  if (map?.sourceRoot) {
    // Always strip the sourceRoot path since otherwise file system information
    // is sent to the browser.
    // Without `sourceRoot` everything implicitly becomes relative to the project root.
    map.sourceRoot = undefined;
  }
  return map;
}

// Vitest 4 names its root plugin "vitest" and nests project plugins.
function isVitestPlugin(plugin: vite.PluginOption): boolean {
  if (Array.isArray(plugin)) return plugin.some(isVitestPlugin);
  return (
    !!plugin &&
    "name" in plugin &&
    (plugin.name === "vitest" ||
      plugin.name === "vitest:config" ||
      plugin.name === "vitest:project")
  );
}
