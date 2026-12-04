// Local-only config for the offline payment flow pack. The repo vitest.config.ts includes
// only src/** and workers/**, so CI does not collect tests/payments/** (config left unedited).
// Run: npx vitest run --config tests/payments/vitest.config.ts
import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  root: path.resolve(__dirname, "../.."),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "../../src"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/payments/**/*.test.ts"],
  },
});
