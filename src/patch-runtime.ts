export const patchImportId = "@marko/vite/patch";
export const patchRuntimeId = "\0marko-patch.mjs";

// The browser's `patch`, from the runtime the templates compile against.
export function getPatchClientRuntime(runtime: string): string {
  return `export { patch } from ${JSON.stringify(runtime)};\n`;
}

// The server's request check and response headers, named with the build's id: a dev
// server's, or the one the browser build adds to the chunk. Both are base36 or
// base64url, as the headers and body lines they travel in require.
export function getPatchServerRuntime(
  runtime: string,
  devBuild: string | undefined,
): string {
  const from = JSON.stringify(runtime);
  return `import { setPatchBuild } from ${from};
setPatchBuild(${devBuild ? JSON.stringify(devBuild) : "__MARKO_PATCH_BUILD__()"});
export { PatchRequestKind, patchRequestKind, patchResponseHeaders } from ${from};
`;
}
