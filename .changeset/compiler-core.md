---
"@marko/vite": major
---

Build the server and browser together with one shared Marko compiler. This requires Vite 8.4.5 or later in the 8.x line, `@marko/compiler` 5.46+ and Marko 5.44+ or 6.6+.

- Replace separate server and browser builds with `vite build --app` or `createBuilder()` followed by `builder.buildApp()`. Custom builders should build servers before the client.
- Remove the `linked` option. Marko adds pages discovered by the server to the client’s existing entries. Move server-only inputs out of shared build options into the server environment. A shared `build.ssr` path can stay. Standalone builds and Storybook previews keep their own entries.
- The `isEntry` filter receives the resolved template filename for root-relative and package imports.
- Use the dev server for live updates to linked pages. Standalone builds support `vite build --watch`.
- The plugin uses `@marko/compiler/core`. Its compiler and taglibs are local to the project. Global compiler configuration and taglib registrations no longer apply.
- The `translator` option now selects the translator. Remove the unused `babelConfig` option.
- The compiler handles page assets, including lazy templates. The deprecated `getMarkoAssetCodeForEntry` hook and `API` type namespace have been removed.
- Extracted modules use a query on the template path, for example `./page.marko?marko-virtual=.css`.

Linked builds now support server environments that are not named `ssr`, additional environments such as workers, relative roots and repeated `builder.buildApp()` calls. `vite build --watch` rebuilds when you add a tag or style file, and the dev server recompiles templates after a package install.

The dev server now works with `@cloudflare/vite-plugin`. Pages loaded while it is still starting get their browser code, and Marko 5 apps no longer crash on the first start.
