import type { Options } from "../../..";

export const ssr = true;
// The component loaded on render must hydrate under the custom runtime ID.
export const options: Options = {
  translator: "marko/translator",
  runtimeId: "M_20a04ad2",
};
export const steps = [
  () => {
    browser.window.document.querySelector<HTMLElement>("#clickable")!.click();
  },
];
