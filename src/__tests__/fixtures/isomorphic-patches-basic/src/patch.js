import {
  PatchRequestKind,
  patchRequestKind,
  patchResponseHeaders,
} from "@marko/vite/patch";

import template from "./template.marko";

// The page's patch for this build's request; another build's is refused, and a
// browser's own load or embed of the URL (another site's `<script src>`) gets none.
export function answerPatch(req, res) {
  const headers = new Headers(req.headers);
  const kind = patchRequestKind(headers);
  if (!kind) {
    res.statusCode = 404;
    return res.end();
  }
  res.writeHead(
    kind === PatchRequestKind.Patch ? 200 : 412,
    patchResponseHeaders(kind, headers),
  );
  if (kind === PatchRequestKind.Patch) {
    template.patch({ page: "Patch" }, headers).pipe(res);
  } else {
    res.end();
  }
}
