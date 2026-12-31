// @vitest-environment jsdom
import { fireEvent, render } from "@marko/testing-library";
import { expect, test } from "vitest";

import Counter from "./counter.marko";

test("a jsdom docblock in a node project mounts the dom compile", async () => {
  const { getByRole } = await render(Counter);
  await fireEvent.click(getByRole("button"));
  await expect.poll(() => getByRole("button").textContent).toBe("Count: 1");
});
