import { fireEvent, render } from "@marko/testing-library";
import { expect, test } from "vitest";

import ClassCounter from "./class-counter.marko";

test("mounts and updates a class component", async () => {
  const { getByRole } = await render(ClassCounter);
  await fireEvent.click(getByRole("button"));
  await expect.poll(() => getByRole("button").textContent).toBe("Count: 1");
});
