// Stands in for a Marko translator from before patches, which has no `patch`
// runtime entry to give.
import { getRuntimeEntryFiles as getEntryFiles } from "marko/translator";

export * from "marko/translator";
export function getRuntimeEntryFiles(output, optimize) {
  return getEntryFiles(output, optimize);
}
