export const ssr = true;
export const logTransforms = true;
export const hmr = [
  {
    // A `marko.json` added beside the page defines a tag over a native one.
    changes: [
      [
        "src/marko.json",
        null,
        '{ "<aside>": { "template": "./asides/fancy.marko" } }\n',
      ],
    ],
  },
  { changes: [["src/marko.json", "fancy", "plain"]] },
  { changes: [["src/marko.json", null, null]] },
  {
    // A `marko-tag.json` added to a tag's folder names another template.
    changes: [
      [
        "src/tags/greeting/marko-tag.json",
        null,
        '{ "template": "./alt.marko" }\n',
      ],
    ],
  },
  { changes: [["src/tags/greeting/marko-tag.json", "alt", "other"]] },
  { changes: [["src/tags/greeting/marko-tag.json", null, null]] },
];
