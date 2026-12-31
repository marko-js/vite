import * as cjs from "marko-cjs-helpers";
import * as esm from "marko-helpers";
import { expect, test } from "vitest";

import Counter from "./counter.marko";

for (const [type, { render }] of Object.entries({ cjs, esm })) {
  test(`mounts the dom compile with ${type} helpers from a package`, async () => {
    const { getByRole } = await render(Counter);
    await esm.fireEvent.click(getByRole("button"));
    await expect.poll(() => getByRole("button").textContent).toBe("Count: 1");
  });
}
