export const ssr = true;
export const logTransforms = true;
export const hmr = [
  {
    // A style file added beside the page is one it imports.
    changes: [["src/template.style.css", null, "div { color: blue }\n"]],
  },
  { changes: [["src/template.style.css", null, null]] },
];
