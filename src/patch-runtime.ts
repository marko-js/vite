export const patchImportId = "@marko/vite/patch";
export const patchRuntimeId = "\0marko-patch.mjs";

// The browser's `patch`, and the act a router installs around routed handlers
// (`routeActs`), from the runtime the templates compile against.
export function getPatchClientRuntime(runtime: string): string {
  return `export { patch, routeActs } from ${JSON.stringify(runtime)};\n`;
}

// The server's request check and response headers, named with the build's id.
// A build hashes the browser build, which is written after the server's, so its
// chunk holds this same-length placeholder until the id replaces it. Both ids are
// base36 or base64url, as the headers and body lines they travel in require.
export const patchBuildPlaceholder = "marko!pb";

export function getPatchServerRuntime(
  runtime: string,
  build = patchBuildPlaceholder,
): string {
  const from = JSON.stringify(runtime);
  return `import { setPatchBuild } from ${from};
setPatchBuild(${JSON.stringify(build)});
export { PatchRequestKind, patchRequestKind, patchResponseHeaders } from ${from};
`;
}
