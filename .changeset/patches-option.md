---
"@marko/vite": minor
---

Add the experimental `patches` option, which compiles templates for Marko's persisted pages. While patches are experimental, Marko Run's `patches` option is the supported way to use them. It needs a Marko release with patch support. Optimized builds also number templates by their sorted paths, so builds of the same files match on any machine.
