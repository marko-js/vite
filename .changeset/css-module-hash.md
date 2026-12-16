---
"@marko/vite": patch
---

Keep CSS module class names stable across development server restarts and checkout paths. Vite now hashes the styles from `<style/styles>` without their source maps. DevTools can still trace styles back to the original Marko template, including in prebundled workspace packages.
