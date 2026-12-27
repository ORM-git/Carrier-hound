// The offline payment flow pack's own vitest project. The repo vitest.config.ts includes only src/** and
// workers/**, so this project is not part of the unit shards; CI runs it as a registered suite in
// scripts/suite-runner.ts (script-suite shard 2/3), which is what makes it visible to the gate.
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
