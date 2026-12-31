---
type: dx
impact: low
effort: med
site: src/index.ts › fileNameToURL
---

# Link entry templates outside the Vite root

A linked page must be under the Vite root. In development `fileNameToURL` throws "Entry templates must exist under the current root directory." A build fails later in `vite:build-html`, because the page's HTML input is named `../../node_modules/button/button.marko.html`, and that error says nothing about the root. This comes up in a monorepo with a hoisted `node_modules`, where `renderHTML` from `@marko/vitest` cannot render a dependency's own template. In development, returning `/@fs/<path>` instead of throwing is enough when `server.fs.allow` covers the file. A build needs HTML inputs and manifest keys without `../`, or at least the same message as development.

Check: with a Vite root of `packages/app` and a template at the repository's `node_modules/button/button.marko`, import `button` in a Browser Mode test. `renderHTML(Button)` rejects with the message above, and `renderHTML(Button, {}, { production: true })` rejects with `The "fileName" or "name" properties of emitted chunks and assets must be strings that are neither absolute nor relative paths`.
