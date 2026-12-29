import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    // Playwright owns e2e/, so Vitest must not collect its specs.
    exclude: [...configDefaults.exclude, "e2e/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      exclude: ["dist/**"],
      thresholds: {
        statements: 90,
        branches: 79,
        functions: 92,
        lines: 91,
      },
    },
  },
});
