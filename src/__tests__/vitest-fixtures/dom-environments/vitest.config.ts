import { defineConfig } from "vitest/config";

import marko from "../../../index";

export default defineConfig({
  plugins: [marko()],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          globalSetup: "./global-setup.js",
          environment: "node",
          include: ["*.node.test.js"],
        },
      },
      {
        extends: true,
        test: {
          name: "jsdom",
          environment: "jsdom",
          include: ["*.dom.test.js"],
        },
      },
      {
        extends: true,
        test: {
          name: "happy-dom",
          environment: "happy-dom",
          include: ["*.dom.test.js"],
        },
      },
    ],
  },
});
