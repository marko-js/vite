<h1 align="center">
  <!-- Logo -->
  <img src="https://user-images.githubusercontent.com/4985201/115444712-ca550500-a1c9-11eb-9897-238ece59129c.png" height="118"/>
  <br/>
  @marko/vite
	<br/>

  <!-- Language -->
  <a href="http://typescriptlang.org">
    <img src="https://img.shields.io/badge/%3C%2F%3E-typescript-blue.svg" alt="TypeScript"/>
  </a>
  <!-- Format -->
  <a href="https://github.com/prettier/prettier">
    <img src="https://img.shields.io/badge/styled_with-prettier-ff69b4.svg" alt="Styled with prettier"/>
  </a>
  <!-- CI -->
  <a href="https://github.com/marko-js/vite/actions/workflows/ci.yml">
    <img src="https://github.com/marko-js/vite/actions/workflows/ci.yml/badge.svg" alt="Build status"/>
  </a>
  <!-- Coverage -->
  <a href="https://codecov.io/gh/marko-js/vite">
    <img src="https://codecov.io/gh/marko-js/vite/branch/main/graph/badge.svg?token=3VFGDEC7G7"/>
  </a>
  <!-- NPM Version -->
  <a href="https://npmjs.org/package/@marko/vite">
    <img src="https://img.shields.io/npm/v/@marko/vite.svg" alt="NPM Version"/>
  </a>
  <!-- Downloads -->
  <a href="https://npmjs.org/package/@marko/vite">
    <img src="https://img.shields.io/npm/dm/@marko/vite.svg" alt="Downloads"/>
  </a>
</h1>

A Marko plugin for [Vite](https://vitejs.dev/).

# Installation

Use Vite 8.4.5 or later in the 8.x line, `@marko/compiler` 5.46 or later, and Marko 5.44+ or 6.6+.

```console
npm install @marko/vite
```

# Example config

```javascript
import { defineConfig } from "vite";
import marko from "@marko/vite";
export default defineConfig({
  plugins: [marko()],
});
```

# Vitest

Register `marko()` once in the Vite config Vitest uses. Node tests get the HTML compile. Browser Mode, jsdom and happy-dom tests get the DOM compile. This also works with a custom `--mode`.

In Marko 5, tests of Class components need `environment` set in the config rather than in a `@vitest-environment` comment.

# Base paths

When deploying an application under a nested public path, use Vite's [`base` option](https://vitejs.dev/config/shared-options.html#base) to specify a path to prefix all assets. This option can also be specified with the `BASE_URL` environment variable.

If the base path is not static, see the [basePathVar](#optionsbasepathvar) option for handling more advanced cases.

# Browser asset references

With @marko/vite when a _static relative path_ is used for certain native tag attributes, the relative asset will be imported and processed by Vite.

As an example, with the following template, the `logo.svg` will be imported and processed as if it was a `import` at the root of the file.

```
<img src="./logo.svg">

// Would produce a Vite processed asset and update the src, eg with the following output
<img src="/assets/logo-TwEWmgMb.svg">
```

Most common image, media, and font filetypes are transformed automatically but some file types such as `.js` and `.css` files will not be. Generally these should be imported directly and not rendered as markup. To force the transformation of a path, add `?url` to it. You can see the list of elements and their attributes which are processed [here](./src/relative-assets-transform.ts).

# Linking server pages to browser assets

Use `vite build --app` or call `createBuilder(config)` and then `builder.buildApp()`. Marko discovers pages imported by the server, adds their browser entries to Vite’s `client` build and injects the scripts and styles each page needs. Custom app builders should build the servers that render pages before the client.

Your own client inputs keep their names and run independently. If Vite uses the root `index.html` as its default input, Marko keeps it too. Put server-only inputs under `environments.ssr` because the client can inherit top-level build options. A top-level `build.ssr` path is only built for the server. Other browser environments, library builds and single-environment builds such as `vite build`, `vite build --ssr` and Storybook previews compile independently.

Use the Vite dev server for live updates to linked pages.

For example, to build a server entry at `src/server.js` and write the linked browser assets to `dist/client`, use the following Vite config.

```js
import marko from "@marko/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [marko()],
  environments: {
    ssr: { input: "src/server.js", build: { outDir: "dist/server" } },
    client: { build: { outDir: "dist/client" } },
  },
});
```

Import a page template from the server entry and serve `dist/client` as static files. See the [Vite Express example](https://github.com/marko-js/examples/tree/master/examples/vite-express) for a development server using Vite middleware.

## Browser polyfills and setup code

In linked builds, import browser-only side effects directly from the `.marko` template that needs them. Use `client import` so the module only runs in the browser.

```marko
client import "./polyfills.js";
```

For app-wide polyfills, put the import in a shared layout. You can group several imports in `polyfills.js`. A side-effect import in `component-browser.js` or a JavaScript helper alone can be removed from the production bundle.

Linked builds follow setup imports and your own client entries through static and dynamic JavaScript imports. At the next template, the same template rules apply. Packages can still declare modules side-effect-free with `sideEffects`.

For finer control, return `true` or `false` for specific modules from `build.rolldownOptions.treeshake.moduleSideEffects`. A plugin that needs to keep a whole module can set `moduleSideEffects: "no-treeshake"`. A hook returning `true` alone can look like Rolldown’s default after another plugin calls `this.resolve()`, so Marko can still prune that module.

# Options

### options.runtimeId

In some cases you may want to embed multiple isolated copies of Marko on the page. Since Marko relies on some `window` properties to initialize this can cause issues. For example, by default Marko will read the server rendered hydration code from `window.$components`. In Marko you can change these `window` properties by rendering with `{ $global: { runtimeId: "MY_MARKO_RUNTIME_ID" } }` as input on the server side.

This plugin exposes a `runtimeId` option produces output that automatically sets `$global.runtimeId` on the server side and initializes properly in the browser.

```js
marko({ runtimeId: "MY_MARKO_RUNTIME_ID" });
```

### options.isEntry

By default, Marko treats a template imported from server JavaScript as a page. Use `isEntry(filename, importer)` to narrow that selection when the server also imports components. The callback receives the resolved template filename and the importing module’s ID. Return `false` to import the template without the page wrapper.

```js
marko({ isEntry: (filename) => filename.endsWith(".page.marko") });
```

### options.patches

Compiles templates for Marko's persisted pages so navigation can patch the page in the browser instead of loading a new document. This option is experimental and used through [Marko Run](https://github.com/marko-js/run)'s own `patches` option, which turns it on. It needs a Marko release with patch support and a build that [links server pages to browser assets](#linking-server-pages-to-browser-assets).

### options.basePathVar

Set this to the name of a global variable that holds the public URL of the assets directory, including its trailing slash. For a site under `/shop/` using Vite’s default `assetsDir`, use `/shop/assets/`.

If you use a separate asset origin, configure it to allow cross-origin requests for scripts and styles.

First configure `@marko/vite`.

```js
marko({ basePathVar: "__MY_ASSET_BASE_PATH__" });
```

Then ensure you set that variable at runtime.

```js
globalThis.__MY_ASSET_BASE_PATH__ = "/shop/assets/";
await import("./dist/index.mjs");
```

Initialize the global before loading the server and its dependencies. In a split ESM build, imported chunks run before the entry body. If an adapter supplies an entry banner, its first static import can load a synchronous initializer. An assignment in the entry body can run too late.

## Code of Conduct

This project adheres to the [eBay Code of Conduct](./.github/CODE_OF_CONDUCT.md). By participating in this project you agree to abide by its terms.
