export const ssr = true;
export const logTransforms = true;
// The `marko.json` names a tags folder outside the root, which Vite does not
// watch.
export const hmr = [
  {
    // A tag added there takes over the native element.
    changes: [
      [
        "../../outside-root-tags/aside.marko",
        null,
        "<!-- use tags -->\n<span>Custom tag</span>\n",
      ],
    ],
  },
  { changes: [["../../outside-root-tags/aside.marko", null, null]] },
];
