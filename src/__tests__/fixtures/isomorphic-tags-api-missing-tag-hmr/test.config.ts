export const ssr = true;
export const logTransforms = true;
export const env = { MARKO_AGENT_FIX_GUIDE: "0" };
// Only the `marko.json` names `widgets` as a tags folder, whose templates say
// they use the Tags API.
export const hmr = [
  {
    // The child names a tag there is not yet: the page fails when opened again.
    changes: [["src/widgets/child-tag.marko", "Child", "Child <greeting/>"]],
    reload: true,
  },
  {
    // Adding the tag recompiles the child that names it, which is not touched.
    // The page is the test server's error page, with no Vite client to update.
    changes: [
      [
        "src/widgets/greeting.marko",
        null,
        "<!-- use tags -->\n<b>Greeting</b>\n",
      ],
    ],
    reload: true,
  },
  {
    // Removing it fails the child again.
    changes: [["src/widgets/greeting.marko", null, null]],
    reload: true,
  },
];
