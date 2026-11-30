---
type: dx
impact: low
effort: low
site: package.json (branch `v-5`) › scripts.release
---

# Publish `v-5` releases through `changeset publish` so they are tagged

On the `v-5` branch `scripts.release` is `npm run build && npm publish`. `changesets/action@v1` finds what was published from the `New tag:` line `changeset publish` prints, and `npm publish` prints none, so 5.4.8, 5.4.9 and 5.4.10 are on npm with no git tag or GitHub release. Use `changeset publish --tag ${NPM_CONFIG_TAG:-latest}` there, as `main` does; the tag must stay `v-5`, or a maintenance release becomes `latest`. Keep that branch on `changesets/action@v1` while it has `@changesets/cli` 2: v2 of the action rejects it. The three missing releases need to be created by hand.

Check: `git show origin/v-5:package.json | grep '"release"'` shows `npm publish`, `npm view @marko/vite@5.4.10 version` prints `5.4.10`, and `git ls-remote --tags origin v5.4.10` prints nothing.
