import { render } from "@marko/testing-library";
import { expect, test } from "vitest";

import Counter from "./counter.marko";

test("renders the html compile", async () => {
  const { getByRole } = await render(Counter);
  expect(getByRole("button").textContent).toBe("Count: 0");
});
