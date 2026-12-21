---
type: perf
impact: low
effort: med
site: src/index.ts › hotUpdate
---

# Skip the SSR reload check's transform for a template nothing imports any more

`hotUpdate` in the ssr environment calls `transformRequest` for every module in the update that `ssrTransformCache` has, to compare its code and decide on a full reload. A template another stopped importing (eg the one a removed `marko.json` pointed a tag at) keeps its `ssrTransformCache` entry and its compile cache entry, so whenever the plugin's compiler (`invalidate` in `watchChange`) reports it stale again (any change its tag lookup read, like an entry added to a tags folder) it is compiled again for nothing. Dropping a module's `ssrTransformCache` entry once Vite prunes it from its importers would bound the check to templates still in use; a module loaded directly with `ssrLoadModule` has no importers either, so the importer count alone cannot decide it.

Check: in `src/__tests__/fixtures/isomorphic-tags-api-taglib-hmr/__snapshots__/dev-hmr.expected.md`, HMR 3 to 5 (the `marko-tag.json` steps, after `marko.json` was removed) list `ssr: src/asides/fancy.marko` and `ssr: src/asides/plain.marko`, which nothing imports by then.
