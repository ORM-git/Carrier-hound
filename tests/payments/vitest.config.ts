// Runs only tests/payments/** (the root vitest.config.ts includes src/** and workers/** only, so the
// default `npm run test:unit` / CI `test:all` do NOT pick these up). Run:
//   npx vitest run --config tests/payments/vitest.config.ts
import { defineConfig } from "vitest/config";
import path from "path";

const root = path.resolve(__dirname, "../..");

export default defineConfig({
  root,
  resolve: { alias: { "@": path.resolve(root, "src") } },
  test: { environment: "node", include: ["tests/payments/**/*.test.ts"] },
});
