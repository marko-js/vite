---
type: dx
impact: low
effort: low
site: package.json › scripts.build
---

# Remove stale declarations from local builds

After a module is deleted or renamed, `pnpm run build` leaves its previous declaration in `dist`. This can make a removed module look available when inspecting a local build. Clear the output directory and incremental build state before a clean local build.

To reproduce, add `src/temporary.ts` containing `export const value = 1;` and run `pnpm run build`. Delete the temporary source and build again. The file `dist/temporary.d.ts` remains.
