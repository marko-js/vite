import { expect, inject, test } from "vitest";

import Parent from "./parent.marko";

test("applies the current inline style", () => {
  Parent.mount({}, document.body);
  expect(getComputedStyle(document.querySelector("p")).color).toBe(
    inject("expected"),
  );
});
