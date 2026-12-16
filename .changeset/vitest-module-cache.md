---
"@marko/vite": patch
---

Keep Vitest watch reruns up to date when child tags, tag libraries, or inline styles change. Tests now pick up newly added tags and recover after a missing or invalid tag is fixed.

Vitest 5 test runs skip the disk cache for Marko templates and modules with tag imports such as `import Child from "<child>"`, since their compiled output depends on other files.
