import { expect, inject, test } from "vitest";

import Parent from "./parent.marko";

test("renders the current tags", () => {
  Parent.mount({}, document.body);
  expect(document.body.textContent).toBe(inject("expected"));
});
