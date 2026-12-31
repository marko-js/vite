import { defineConfig } from "vitest/config";

import marko from "../../../index";

export default defineConfig({
  plugins: [marko()],
  test: { environment: "jsdom", include: ["class.dom.test.js"] },
});
