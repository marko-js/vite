export const ssr = false;
// The page names a tag there is not yet, so its first compile fails.
export const error = true;
export const watch = [
  {
    // Adding the tag builds the page, which is not touched.
    changes: [["src/tags/greeting.marko", null, "<b>Greeting</b>\n"]],
  },
];
