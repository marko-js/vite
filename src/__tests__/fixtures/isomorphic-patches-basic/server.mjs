// In production, simply start up the http server.
import fs from "fs";
import { createServer } from "http";
import path from "path";
import serve from "serve-handler";
import url from "url";

import { handler } from "./dist/index.mjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const serveOpts = { public: path.resolve(__dirname, "dist") };

// The browser build's id replaced the placeholder its server chunks were
// written with (`patchBuildPlaceholder`).
for (const file of fs.readdirSync(serveOpts.public, { recursive: true })) {
  if (
    file.endsWith(".mjs") &&
    fs
      .readFileSync(path.join(serveOpts.public, file), "utf8")
      .includes("marko!pb")
  ) {
    throw new Error(
      `The server chunk ${file} still holds the build's placeholder.`,
    );
  }
}

export default createServer(async (req, res) => {
  await handler(req, res);
  if (res.headersSent) return;
  await serve(req, res, serveOpts);
});
