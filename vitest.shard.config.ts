import { mergeConfig } from "vitest/config";
import baseConfig from "./vitest.config";

/**
 * Config for one shard of the unit-test job in .github/workflows/ci.yml.
 *
 * The shards run the same tests as `npm run test:unit`: same include patterns,
 * same setup file, same environment, all inherited from vitest.config.ts. Only
 * the coverage output differs. Three shards each see about a third of the
 * suite, so a shard's percentages are a fraction of the suite's and the
 * whole-suite thresholds would fail every shard. They are turned off here and
 * applied once, to the merged report, by scripts/merge-coverage.ts.
 *
 * The report directory is not set here: the workflow passes
 * `--coverage.reportsDirectory=coverage-shard-<n>` so each shard uploads its own
 * artifact.
 */
export default mergeConfig(baseConfig, {
  test: {
    coverage: {
      reporter: ["json"],
      thresholds: { lines: 0, statements: 0, functions: 0, branches: 0 },
    },
  },
});
