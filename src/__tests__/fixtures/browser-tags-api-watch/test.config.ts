export const ssr = false;
export const env = { MARKO_AGENT_FIX_GUIDE: "0" };
export const watch = [
  {
    // Reading its whole input changes how the page calls the child.
    changes: [
      [
        "src/tags/child-tag.marko",
        "Hello ${input.name}",
        "Hey ${JSON.parse(JSON.stringify(input)).name}",
      ],
    ],
  },
  {
    // The page names a tag there is not yet.
    changes: [
      ["src/template.marko", "<color-probe/>", "<color-probe/>\n  <greeting/>"],
    ],
  },
  {
    // Adding the tag builds the page, which is not touched.
    changes: [["src/tags/greeting.marko", null, "<b>Greeting</b>\n"]],
  },
  {
    // A style file added beside the page is one it imports.
    changes: [["src/template.style.css", null, "div { color: blue }\n"]],
  },
  {
    // No template read this file, though the page's folder is watched.
    changes: [["src/notes.txt", null, "Notes that no template reads.\n"]],
  },
];
