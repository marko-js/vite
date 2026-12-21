export const ssr = true;
export const logTransforms = true;
// The page renders the tag two levels below it in the browser, too.
export function steps() {
  browser.window.document.querySelector<HTMLElement>("#toggle")!.click();
}
export const hmr = [
  {
    // A tag two levels below the page is edited.
    changes: [
      [
        "src/tags/grandchild-tag.marko",
        "Hello ${input.name}",
        "Hi ${input.name}",
      ],
    ],
    steps,
  },
  {
    // Reading its whole input changes how the child passes its own on, and so
    // how the page's browser module calls the child.
    changes: [
      [
        "src/tags/grandchild-tag.marko",
        "Hi ${input.name}",
        "Hey ${JSON.parse(JSON.stringify(input)).name}",
      ],
    ],
    steps,
  },
  {
    // The tag becomes interactive, which the page's browser entry hydrates
    // where the server rendered it.
    changes: [
      [
        "src/tags/grandchild-tag.marko",
        "<div>",
        "<let/count=0>\n<div onClick() { count++ }>",
      ],
      ["src/tags/grandchild-tag.marko", "</div>", " (${count})</div>"],
    ],
    steps: [
      () => {
        browser.window.document
          .querySelector<HTMLElement>("#server div")!
          .click();
      },
      steps,
    ],
  },
  {
    // No template read this file, so nothing compiles again.
    changes: [["src/notes.txt", "no template", "still no template"]],
  },
];
