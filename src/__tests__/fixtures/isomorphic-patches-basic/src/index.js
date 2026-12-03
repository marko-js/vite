import template from "./template.marko";

// Patches are answered from their own server chunk, loaded as the server
// starts: the build's id must reach it too, and name the build before any
// document renders.
const { answerPatch } = await import("./patch.js");

export function handler(req, res) {
  const { pathname } = new URL(req.url, "http://localhost");
  // A page's patch is at its path with a final `!`, marko's recommended convention.
  if (pathname === "/!") {
    answerPatch(req, res);
  } else if (pathname === "/") {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    template.render({ page: "Document" }).pipe(res);
  }
}
