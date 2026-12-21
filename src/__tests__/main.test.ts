import { defaultNormalizer, defaultSerializer } from "@marko/fixture-snapshots";
import { diffLines } from "diff";
import { once } from "events";
import fs from "fs";
import type http from "http";
import { JSDOM } from "jsdom";
import snap from "mocha-snap";
import { createRequire } from "module";
import net from "net";
import path from "path";
import url from "url";
import { stripVTControlCharacters } from "util";
import type { DevEnvironment, Plugin, Rolldown, Rollup } from "vite";

import markoPlugin, { type Options } from "..";
import { type Browser, fromURL } from "./utils/create-browser";
import injectHmrEventsPlugin from "./utils/inject-hmr-events-plugin";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

declare global {
  var browser: Browser;
  interface Window {
    __nextHmr?: Promise<void>;
  }
}

type Step = () => Promise<unknown> | unknown;
// A `null` find creates the file, which is removed after the test; a `null`
// replace removes it, restored after the test if the fixture has it.
type HMRChange = [file: string, find: string | null, replace: string | null];
type HMRStep = {
  changes: HMRChange[];
  steps?: Step | Step[];
  /** Opens the page again after the change, as a user would when nothing updates it. */
  reload?: true;
  /** Restarts the server after the change (`server.restart()`), then opens the page again. */
  restart?: true;
};

interface FixtureConfig {
  ssr: boolean;
  steps?: Step | Step[];
  afterDev?: Step;
  hmr?: HMRStep[];
  /** Lists the fixture modules each `hmr` change transforms again. */
  logTransforms?: true;
  /**
   * Changes made under `vite build --watch`, each snapshot once rebuilt (no
   * `ssr`); with `error`, the first build is the one that fails.
   */
  watch?: HMRStep[];
  options?: Options;
  env?: Record<string, string>;
  /** The fixture fails to compile: snapshot the error Vite prints instead of a page. */
  error?: true;
}

const requireCwd = createRequire(process.cwd());
let vite: typeof import("vite");
let browser: Browser;

before(async () => {
  vite = await import("vite");
});

const FIXTURES = path.join(__dirname, "fixtures");

for (const fixture of fs.readdirSync(FIXTURES)) {
  describe(fixture, () => {
    const dir = path.join(FIXTURES, fixture);
    const config = requireCwd(
      path.join(dir, "test.config.ts"),
    ) as FixtureConfig;

    // An error snapshot must not depend on whether a coding agent runs it.
    const env = config.error
      ? { MARKO_AGENT_FIX_GUIDE: "0", ...config.env }
      : config.env;

    if (env) {
      const preservedEnv: [string, string | undefined | false][] = [];
      before(() => {
        for (const [key, value] of Object.entries(env)) {
          preservedEnv.push([
            key,
            key in process.env ? process.env[key] : false,
          ]);
          process.env[key] = value;
        }
      });

      after(() => {
        for (const [key, value] of preservedEnv) {
          if (value === false) {
            delete process.env[key];
          } else {
            process.env[key] = value;
          }
        }
      });
    }

    if (config.error) {
      it("dev", () => snapDevError(dir, config));
      it("build", () => snapBuildError(dir, config));
      if (config.watch) {
        it("build (watch)", () => testBuildWatch(dir, config));
      }
      return;
    }

    const steps = toSteps(config.steps);

    if (config.ssr) {
      it("dev", async () => {
        const { default: middleware, devServer } = await import(
          url.pathToFileURL(path.join(dir, "dev-server.mjs")).href
        );
        const server = middleware.listen(0) as http.Server;
        try {
          await once(server, "listening");
          await testPage(dir, steps, getPort(server));
        } finally {
          server.close();
          await devServer.close();
        }
      });

      it("build", async () => {
        const builder = await vite.createBuilder({
          root: dir,
          logLevel: "error",
          plugins: [markoPlugin(config.options)],
          build: { minify: false, assetsInlineLimit: 0, emptyOutDir: false },
          environments: {
            ssr: {
              build: {
                ssr: path.join(dir, "src/index.js"),
                rolldownOptions: { output: { entryFileNames: "[name].mjs" } },
              },
            },
          },
        });
        await builder.buildApp();

        const server = (
          await import(url.pathToFileURL(path.join(dir, "server.mjs")).href)
        ).default.listen(0) as http.Server;

        try {
          await once(server, "listening");
          await testPage(dir, steps, getPort(server));
        } finally {
          server.close();
        }
      });

      if (config.hmr) {
        it("dev (hmr)", async () => {
          await testHMR(dir, config);
        });
      }
    } else {
      it("dev", async () => {
        const devServer = await vite.createServer({
          root: dir,
          cacheDir: "node_modules/.vite",
          server: {
            port: 0,
            hmr: false,
            watch: null,
          },
          logLevel: "error",
          optimizeDeps: { force: true },
          plugins: [markoPlugin(config.options)],
        });

        try {
          await devServer.listen();
          await testPage(dir, steps, getPort(devServer.httpServer!));
        } finally {
          await devServer.close();
        }
        await config.afterDev?.();
      });

      it("build", async () => {
        await vite.build({
          root: dir,
          logLevel: "error",
          plugins: [markoPlugin(config.options)],
          build: {
            write: true,
            minify: false,
          },
        });

        const previewServer = await vite.preview({
          root: dir,
          server: {
            watch: {
              ignored: [
                "**/node_modules/**",
                "**/dist/**",
                "**/__snapshots__/**",
              ],
            },
          },
          preview: { port: 0 },
        });

        try {
          await testPage(dir, steps, getPort(previewServer.httpServer));
        } finally {
          await previewServer.close();
        }
      });

      if (config.hmr) {
        it("dev (hmr)", async () => {
          await testHMR(dir, config);
        });
      }

      if (config.watch) {
        it("build (watch)", async () => {
          await testBuildWatch(dir, config);
        });
      }
    }
  });
}

async function snapDevError(dir: string, config: FixtureConfig) {
  const devServer = await vite.createServer({
    root: dir,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [markoPlugin(config.options)],
  });

  try {
    const error = await getRejection(
      config.ssr
        ? devServer.ssrLoadModule(path.join(dir, "src/index.js"))
        : transformImports(devServer.environments.client, "/src/index.js"),
    );
    // How Vite prints a failed request in the terminal and error overlay.
    await snap(
      errorSnapshot(dir, vite.buildErrorMessage(error, [error.message], false)),
      { ext: ".md", dir },
    );
  } finally {
    await devServer.close();
  }
}

async function snapBuildError(dir: string, config: FixtureConfig) {
  const error = await getRejection(
    vite.build({
      root: dir,
      logLevel: "silent",
      plugins: [markoPlugin(config.options)],
      build: {
        write: false,
        ssr: config.ssr ? path.join(dir, "src/index.js") : undefined,
      },
    }),
  );
  // Rolldown's message is its whole report: id, position, message and frame.
  await snap(errorSnapshot(dir, error.message), { ext: ".md", dir });
}

async function getRejection(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (err) {
    return err as Rollup.RollupError;
  }
  throw new Error("Expected the fixture to fail to compile");
}

// Requests a module and every fixture module it imports, as a page would.
async function transformImports(
  env: DevEnvironment,
  moduleUrl: string,
  seen = new Set<string>(),
) {
  if (seen.has(moduleUrl)) return;
  seen.add(moduleUrl);
  await env.transformRequest(moduleUrl);
  const mod = await env.moduleGraph.getModuleByUrl(moduleUrl);
  for (const dep of mod?.importedModules ?? []) {
    if (dep.file?.startsWith(env.config.root)) {
      await transformImports(env, dep.url, seen);
    }
  }
}

function errorSnapshot(dir: string, message: string) {
  // Compiler messages print paths with the platform separator; ids use `/`.
  const posix = (text: string) => text.replaceAll(path.sep, "/");
  const text = posix(stripVTControlCharacters(message))
    .replaceAll(`${posix(dir)}/`, "")
    .replaceAll(`${posix(path.relative(process.cwd(), dir))}/`, "");
  return `\`\`\`\n${text.replace(/^\n+|\s+$/g, "")}\n\`\`\`\n`;
}

async function testHMR(dir: string, config: FixtureConfig) {
  const hmrSteps = config.hmr!;
  const changedFiles: ChangedFiles = { original: new Map(), created: [] };
  const transformed = new Set<string>();

  const devServer = await vite.createServer({
    root: dir,
    mode: "development",
    cacheDir: "node_modules/.vite-hmr",
    appType: config.ssr ? "custom" : "spa",
    logLevel: "error",
    plugins: [
      markoPlugin(config.options),
      injectHmrEventsPlugin(),
      config.logTransforms && logTransformsPlugin(dir, transformed),
    ],
    optimizeDeps: { force: true },
    server: {
      port: 0,
      hmr: true,
      watch: {
        ignored: ["**/node_modules/**", "**/dist/**", "**/__snapshots__/**"],
      },
    },
    build: {
      assetsInlineLimit: 0,
    },
  });

  // A restart replaces the server's middlewares, so it is added again.
  const useSSRHandler = () => {
    if (!config.ssr) return;
    devServer.middlewares.use(async (req, res, next) => {
      try {
        const { handler } = await devServer.ssrLoadModule(
          path.join(dir, "./src/index.js"),
        );
        await handler(req, res, next);
      } catch (err: any) {
        devServer.ssrFixStacktrace(err);
        return next(err);
      }
    });
  };
  useSSRHandler();

  try {
    await devServer.listen();
    let port = getPort(devServer.httpServer!);
    await openPage(port);

    let snapshot = "";
    let prevHtml: string | undefined;
    let prevRawHtml: string | undefined;

    snapshot += `# Loading\n\n`;
    const initialHtml = getHTML();
    prevRawHtml = getRawHTML();
    snapshot += htmlSnapshot(initialHtml, prevHtml);
    prevHtml = initialHtml;

    for (const [i, step] of toSteps(config.steps).entries()) {
      snapshot += `# Step ${i}\n${getStepString(step)}\n\n`;
      await step();
      await browser.drain();
      const stepHtml = getHTML();
      if (stepHtml === prevHtml) continue;
      snapshot += htmlSnapshot(stepHtml, prevHtml);
      prevHtml = stepHtml;
      prevRawHtml = getRawHTML();
    }

    let prevReloadCount = browser.reloadCount;

    for (const [hmrIdx, hmrStep] of hmrSteps.entries()) {
      const pageBefore = getPageError(dir) ?? getRawHTML();
      transformed.clear();
      applyChanges(dir, hmrStep.changes, changedFiles);
      let hmrReloads = 0;

      if (hmrStep.restart) {
        // Closed first so its Vite client does not reload it on the restart.
        globalThis.browser?.window.close();
        await devServer.restart();
        useSSRHandler();
        port = getPort(devServer.httpServer!);
        await openPage(port, true);
      } else if (hmrStep.reload) {
        // Nothing tells the page, so it is opened again until the server
        // renders something else, as a user would refresh it.
        for (const deadline = Date.now() + 5000; ;) {
          await sleep(100);
          try {
            await openPage(port, true);
          } catch (err) {
            // Opened while the server took the change in, eg rendered before
            // it and then failed a module it compiles after.
            if (Date.now() < deadline) continue;
            throw err;
          }
          if (
            (getPageError(dir) ?? getRawHTML()) !== pageBefore ||
            Date.now() >= deadline
          ) {
            break;
          }
        }
      } else {
        await Promise.any([
          // If the client entry hasn't installed __nextHmr, never settle so the
          // waitFor below is the only signal (Promise.any would otherwise treat
          // undefined as an immediately fulfilled value).
          browser.window.__nextHmr ?? new Promise<never>(() => {}),
          waitFor(
            () =>
              getRawHTML() !== prevRawHtml ||
              browser.reloadCount !== prevReloadCount,
          ),
        ]);

        // Vite debounces full-page reloads by 20ms after vite:afterUpdate.
        // Sleep longer than the debounce before reading reloadCount.
        await sleep(50);
        await browser.drain();

        hmrReloads = browser.reloadCount - prevReloadCount;
        if (hmrReloads) {
          // JSDOM can't navigate, so simulate the reload by re-opening the page
          // to capture the freshly server-rendered result.
          await openPage(port, true);
        }
      }
      prevReloadCount = browser.reloadCount;

      snapshot += `# HMR ${hmrIdx}`;

      if (hmrStep.restart) {
        snapshot += ` (Restarted)`;
      } else if (hmrStep.reload) {
        snapshot += ` (Reopened)`;
      } else if (hmrReloads) {
        snapshot += ` (Reload${hmrReloads > 1 ? ` x${hmrReloads}` : ""})`;
      } else {
        snapshot += ` (No Reload)`;
      }

      snapshot += `\n${describeChanges(hmrStep.changes)}\n\n`;

      if (config.logTransforms) {
        snapshot += transformed.size
          ? `Transformed:\n${[...transformed]
              .sort()
              .map((id) => `- ${id}\n`)
              .join("")}\n`
          : `Transformed: nothing\n\n`;
      }

      const hmrError = getPageError(dir);
      if (hmrError) {
        snapshot += `${hmrError}\n`;
        prevHtml = undefined;
        prevRawHtml = getRawHTML();
      } else {
        const hmrHtml = getHTML();
        if (hmrHtml !== prevHtml) {
          snapshot += htmlSnapshot(hmrHtml, prevHtml);
          prevHtml = hmrHtml;
          prevRawHtml = getRawHTML();
        } else {
          snapshot += `(no change)\n\n`;
        }
      }

      for (const [i, step] of toSteps(hmrStep.steps).entries()) {
        snapshot += `# HMR ${hmrIdx} Step ${i}\n${getStepString(step)}\n\n`;
        await step();
        await browser.drain();
        const stepHtml = getHTML();
        if (stepHtml === prevHtml) continue;
        snapshot += htmlSnapshot(stepHtml, prevHtml);
        prevHtml = stepHtml;
        prevRawHtml = getRawHTML();
      }
    }

    await snap(snapshot, { ext: ".md", dir });
  } finally {
    // Close the page before the server so the Vite client's reconnect
    // polling (which assumes a restarting dev server) can't keep running
    // against the closed port.
    globalThis.browser?.window.close();
    restoreFiles(changedFiles);
    await devServer.close();
  }
}

async function testBuildWatch(dir: string, config: FixtureConfig) {
  const changedFiles: ChangedFiles = { original: new Map(), created: [] };
  let nextBuild!: (error?: Error) => void;
  let built = new Promise<Error | void>((resolve) => (nextBuild = resolve));
  const watcher = (await vite.build({
    root: dir,
    logLevel: "silent",
    plugins: [markoPlugin(config.options)],
    build: { watch: {}, write: true, minify: false },
  })) as Rolldown.RolldownWatcher;
  watcher.on("event", (event) => {
    if (event.code === "BUNDLE_END") {
      event.result.close();
      nextBuild();
    } else if (event.code === "ERROR") {
      event.result?.close();
      nextBuild(event.error);
    }
  });

  const previewServer = await vite.preview({
    root: dir,
    logLevel: "silent",
    preview: { port: 0 },
  });

  try {
    const initialError = await built;
    if (initialError && !config.error) throw initialError;
    const port = getPort(previewServer.httpServer);
    let snapshot: string;
    let prevHtml: string | undefined;
    if (initialError) {
      snapshot = `# Loading (Build Failed)\n\n${errorSnapshot(dir, initialError.message)}\n`;
    } else {
      await openPage(port);
      prevHtml = getHTML();
      snapshot = `# Loading\n\n${htmlSnapshot(prevHtml)}`;
    }

    for (const [i, watchStep] of config.watch!.entries()) {
      built = new Promise((resolve) => (nextBuild = resolve));
      applyChanges(dir, watchStep.changes, changedFiles);
      const error = await Promise.race([
        built,
        sleep(5000).then(() => false as const),
      ]);
      snapshot += `# Change ${i} (${error === false ? "No Rebuild" : error ? "Build Failed" : "Rebuilt"})\n${describeChanges(watchStep.changes)}\n\n`;

      if (error) {
        snapshot += errorSnapshot(dir, error.message) + "\n";
        prevHtml = undefined;
        continue;
      }

      await openPage(port);
      const html = getHTML();
      snapshot +=
        html === prevHtml ? `(no change)\n\n` : htmlSnapshot(html, prevHtml);
      prevHtml = html;

      for (const [j, step] of toSteps(watchStep.steps).entries()) {
        snapshot += `# Change ${i} Step ${j}\n${getStepString(step)}\n\n`;
        await step();
        await browser.drain();
        const stepHtml = getHTML();
        if (stepHtml === prevHtml) continue;
        snapshot += htmlSnapshot(stepHtml, prevHtml);
        prevHtml = stepHtml;
      }
    }

    await snap(snapshot, { ext: ".md", dir });
  } finally {
    globalThis.browser?.window.close();
    restoreFiles(changedFiles);
    await watcher.close();
    await previewServer.close();
  }
}

interface ChangedFiles {
  /** Each fixture file changed or removed, as the fixture has it. */
  original: Map<string, string>;
  /** Each file created that the fixture does not have. */
  created: string[];
}

function applyChanges(
  dir: string,
  changes: HMRChange[],
  changedFiles: ChangedFiles,
) {
  for (const [file, find, replace] of changes) {
    const filePath = path.join(dir, file);
    const { original, created } = changedFiles;
    const isNew = created.includes(filePath);
    if (!isNew && !original.has(filePath) && fs.existsSync(filePath)) {
      original.set(filePath, fs.readFileSync(filePath, "utf8"));
    }

    if (replace === null) {
      fs.rmSync(filePath);
    } else if (find === null) {
      // Written in a folder the watcher ignores, then moved into place, so
      // the watcher sees one add rather than an add and a change.
      const tmpPath = path.join(dir, "__snapshots__", path.basename(file));
      fs.mkdirSync(path.dirname(tmpPath), { recursive: true });
      fs.writeFileSync(tmpPath, replace);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.renameSync(tmpPath, filePath);
      if (!isNew && !original.has(filePath)) created.push(filePath);
    } else {
      const content = fs.readFileSync(filePath, "utf8");
      const newContent = content.replace(find, replace);
      if (newContent === content) {
        throw new Error(
          `HMR change failed: could not find ${JSON.stringify(find)} in ${file}`,
        );
      }
      fs.writeFileSync(filePath, newContent);
    }
  }
}

function restoreFiles({ original, created }: ChangedFiles) {
  for (const [filePath, content] of original) {
    fs.writeFileSync(filePath, content);
  }
  for (const filePath of created) {
    fs.rmSync(filePath, { force: true });
  }
}

function describeChanges(changes: HMRChange[]) {
  return changes
    .map(([file, find, replace]) =>
      replace === null
        ? `${file}: removed`
        : find === null
          ? `${file}: created with ${JSON.stringify(replace)}`
          : `${file}: ${JSON.stringify(find)} → ${JSON.stringify(replace)}`,
    )
    .join("\n");
}

// Records each fixture module an environment transforms, by path (not one
// whose transform throws, which never reaches this plugin).
function logTransformsPlugin(dir: string, transformed: Set<string>): Plugin {
  const src = path.join(dir, "src") + path.sep;
  return {
    name: "log-transforms",
    enforce: "post",
    transform(_code, id) {
      const file = path.normalize(id.replace(/\?.*$/, ""));
      if (file.startsWith(src)) {
        transformed.add(
          `${this.environment.name}: ${path.relative(dir, file).replaceAll(path.sep, "/")}`,
        );
      }
    },
  };
}

// The error the page shows, when it is the error page of the test server.
function getPageError(dir: string) {
  const { document } = browser.window;
  if (document.title !== "Error") return;
  const pre = document.querySelector("pre");
  return errorSnapshot(
    dir,
    pre
      ? JSDOM.fragment(
          pre.innerHTML.replace(/<br>/g, "\n"),
        ).textContent!.replaceAll("\u00a0", " ")
      : "",
  );
}

async function testPage(dir: string, steps: Step[], port: number) {
  try {
    await openPage(port);

    let snapshot = "";
    let prevHtml: string | undefined;

    snapshot += `# Loading\n\n`;
    const initialHtml = getHTML();
    snapshot += htmlSnapshot(initialHtml, prevHtml);
    prevHtml = initialHtml;

    for (const [i, step] of steps.entries()) {
      snapshot += `# Step ${i}\n${getStepString(step)}\n\n`;
      await step();
      await browser.drain();
      const html = getHTML();
      if (html === prevHtml) continue;
      snapshot += htmlSnapshot(html, prevHtml);
      prevHtml = html;
    }

    await snap(snapshot, { ext: ".md", dir });
  } finally {
    // Close the page before the caller closes its server, so the Vite
    // client's reconnect polling can't keep running against the closed port.
    globalThis.browser?.window.close();
  }
}

/** Opens the page, which may be Vite's error page when `allowError` is set. */
async function openPage(port: number, allowError?: boolean): Promise<void> {
  globalThis.browser?.window.close();
  browser = globalThis.browser = await fromURL(`http://localhost:${port}`);
  while (browser.flush()) {
    // Apply every server flush; tests that assert intermediate streamed
    // states can instead step through flushes one at a time.
  }
  await browser.settle();
  await browser.drain();

  const { document } = browser.window;
  if (document.title === "Error") {
    if (allowError) return;
    const pre = document.querySelector("pre");
    const error = new Error("Error in response");
    if (pre) {
      error.stack = JSDOM.fragment(
        pre.innerHTML.replace(/<br>/g, "\n"),
      ).textContent!;
    }
    throw error;
  }
  if (!document.getElementById("app")) {
    throw new Error("No #app element found");
  }
}

function toSteps(steps?: Step | Step[]): Step[] {
  return steps == null ? [] : Array.isArray(steps) ? steps : [steps];
}

function getHTML() {
  return defaultSerializer(
    defaultNormalizer(
      JSDOM.fragment(
        browser.window.document.getElementById("app")?.innerHTML || "",
      ),
    ),
  )
    .replace(/\/_[a-z0-9_-]+(\.\w+)/gi, "/[hash]$1")
    .replace(/-[a-z0-9_-]+(\.\w+)/gi, "-[hash]$1")
    .replace(/[?&][tv]=[\d.]+/, "");
}

function getRawHTML() {
  return browser.window.document.getElementById("app")?.innerHTML || "";
}

function getPort(server: Pick<net.Server, "address">) {
  // Servers are always started on port 0 — the kernel assigns a free port
  // atomically, unlike probing for one (which races against other sockets,
  // including this process's own outgoing connections).
  return (server.address() as net.AddressInfo).port;
}

async function waitFor(fn: () => boolean, timeout = 5000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (fn()) return;
    await sleep(50);
  }
}

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

function getStepString(step: Step) {
  return step
    .toString()
    .replace(/^.*?{\s*([\s\S]*?)\s*}.*?$/, "$1")
    .replace(/^ {4}/gm, "")
    .replace(/;$/, "");
}

function htmlSnapshot(html: string, prevHtml?: string) {
  if (prevHtml) {
    const diff = diffLines(prevHtml, html)
      .map((part) =>
        part.added ? `+${part.value}` : part.removed ? `-${part.value}` : "",
      )
      .filter(Boolean)
      .join("");
    return `\`\`\`diff\n${diff}\n\`\`\`\n\n`;
  }
  return `\`\`\`html\n${html}\n\`\`\`\n\n`;
}
