import path from "path";

// Compiles with `translator.js`, a stand-in for a translator from before
// patches, so it holds whichever Marko the repo installs.
export const ssr = true;
export const error = true;
export const options = {
  patches: true,
  translator: path.join(__dirname, "translator.js"),
};
