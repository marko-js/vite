import { expect, inject, test } from "vitest";

import Child from "<child>";

test("resolves the nearest tag", () => {
  Child.mount({ name: "outer" }, document.body);
  expect(document.body.textContent).toBe(inject("expected"));
});
