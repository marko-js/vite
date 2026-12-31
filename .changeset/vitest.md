---
"@marko/vite": minor
---

Automatically register the browser commands and middleware for `@marko/vitest` when installed. Browser tests can now render imported Marko templates on the server and test resumption with `renderHTML`.

jsdom and happy-dom tests now work in `projects`, with a `@vitest-environment` comment (except for Class components) and with a custom `--mode`.

`vitest bench` no longer renders a template compiled against an older version of its child tags.
