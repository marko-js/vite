---
"@marko/vite": minor
---

jsdom and happy-dom tests now work in `projects`, with a `@vitest-environment` comment (except for Class components) and with a custom `--mode`.

`vitest bench` no longer renders a template compiled against an older version of its child tags.
