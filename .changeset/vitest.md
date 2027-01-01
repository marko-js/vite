---
"@marko/vite": patch
---

Fix jsdom and happy-dom tests in Vitest `projects`, with a `@vitest-environment` comment (except for Class components) and with a custom `--mode`. `vitest bench` no longer renders a template compiled against an older version of its child tags.

Show streamed pages in Safari during development. WebKit could hold the script that reveals the page until the response ended. Generated entries also no longer cause warnings about missing source files.
