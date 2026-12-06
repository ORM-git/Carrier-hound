// Runs tests/security/** only, with the root config's alias and setup. The root config includes src/** and workers/**
// only, so CI does not collect these yet: run `npx vitest run --config tests/security/vitest.config.ts`.
import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "../../src") } },
  test: { environment: "node", root: path.resolve(__dirname, "../.."), include: ["tests/security/**/*.test.ts"], setupFiles: ["tests/setup.ts"] },
});
