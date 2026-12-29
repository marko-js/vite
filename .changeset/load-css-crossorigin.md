---
"@marko/vite": patch
---

Add `crossorigin` to the stylesheet links of `<load>` entries, as Vite does for a page's own. A stylesheet that a page and a `<load>` entry share could be fetched twice from another origin.
