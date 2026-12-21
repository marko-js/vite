export const ssr = true;
// Vite does not watch `node_modules`, so what is installed is read again only
// when the dev server restarts, which makes a new compiler.
export const hmr = [
  {
    // A tag written into the installed package, with no install, is seen
    // after a restart, and takes over the native element.
    changes: [
      [
        "node_modules/test-package/tags/aside.marko",
        null,
        "<!-- use tags -->\n<span>Installed tag</span>\n",
      ],
    ],
    restart: true,
  },
  {
    // The installed tag still renders after a lockfile change and restart.
    changes: [["pnpm-lock.yaml", "version: 1.0.0", "version: 1.1.0"]],
    restart: true,
  },
];
