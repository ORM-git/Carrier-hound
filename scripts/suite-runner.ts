import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";

const {
  classifySuite,
  isDbCapable,
  checkTargetAuthorization,
  stripCredentials,
  redactOutput,
  executeSuiteList,
  EXIT_CODES,
  DENIED_PROJECT_REFS: GUARD_DENIED_REFS,
  DEFAULT_TEST_PROJECT_ALLOWLIST: GUARD_DEFAULT_ALLOWLIST,
} = require("./lib/test-guard.cjs");

// Load .env.local if present in normal local workflow
const envLocalPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath });
}

/**
 * An environment a suite needs in order to run at all.
 *
 * `export` means it reads the static export in `out/`, which only the last shard builds. Declared here rather than
 * inferred from the suite's position in the deal: see `selectShard`.
 */
export type SuiteNeed = "export";

export const SUITE_NEEDS: readonly SuiteNeed[] = ["export"];

export interface SuiteSpec {
  name: string;
  command: string;
  classification?: "offline" | "db-read" | "db-write" | "db-anon-write-attempt";
  requiresSupabase?: boolean; // Maintained for backward compatibility
  timeout?: number;
  /** Environments this suite cannot run without. `["export"]` pins it to the shard that builds `out/`. */
  needs?: readonly SuiteNeed[];
}

// In-source documented test-project allowlist. Strictly EMPTY by default.
// Only non-production project refs explicitly listed here can authorize DB-capable suites.
export const TEST_PROJECT_ALLOWLIST: string[] = [...GUARD_DEFAULT_ALLOWLIST];

// Production project reference ID that is strictly denied under all circumstances.
export const DENIED_PROJECT_REFS: string[] = [...GUARD_DENIED_REFS];

export { executeSuiteList };

export const SUITES: SuiteSpec[] = [
  // Pure offline unit & regression suites (always safe to run locally and in CI)
  // The payments pack has its own vitest project (tests/payments/vitest.config.ts); the root config collects only
  // src/** and workers/**, so until this entry the pack ran nowhere in CI and three tests sat red on main.
  { name: "tests/payments (its own vitest project)", command: "npx vitest run --config tests/payments/vitest.config.ts", classification: "offline" },
  { name: "scripts/test-perf-budget-verdict.mjs", command: "node scripts/test-perf-budget-verdict.mjs", classification: "offline" },
  { name: "scripts/test-pinned-artifacts-doc.ts", command: "npx tsx scripts/test-pinned-artifacts-doc.ts", classification: "offline" },
  { name: "scripts/test-config-drift-coverage.ts", command: "npx tsx scripts/test-config-drift-coverage.ts", classification: "offline" },
  { name: "scripts/test-health-degraded.ts", command: "npx tsx scripts/test-health-degraded.ts", classification: "offline" },
  { name: "scripts/test-discovered-at-insert-only.ts", command: "npx tsx scripts/test-discovered-at-insert-only.ts", classification: "offline" },
  { name: "scripts/test-ingest-ai-enrichment-wiring.ts", command: "npx tsx scripts/test-ingest-ai-enrichment-wiring.ts", classification: "offline" },
  { name: "scripts/test-normalize-date-naive-utc.ts", command: "npx tsx scripts/test-normalize-date-naive-utc.ts", classification: "offline" },
  { name: "scripts/test-description-truncation.ts", command: "npx tsx scripts/test-description-truncation.ts", classification: "offline" },
  { name: "scripts/test-description-extraction.ts", command: "npx tsx scripts/test-description-extraction.ts", classification: "offline" },
  { name: "scripts/test-extraction-contract.ts", command: "npx tsx scripts/test-extraction-contract.ts", classification: "offline" },
  { name: "scripts/test-description-sections.ts", command: "npx tsx scripts/test-description-sections.ts", classification: "offline" },
  { name: "scripts/test-description-sections-wiring.ts", command: "npx tsx scripts/test-description-sections-wiring.ts", classification: "offline" },
  { name: "scripts/test-stale-copy-gate.ts", command: "npx tsx scripts/test-stale-copy-gate.ts", classification: "offline" },
  { name: "scripts/test-disappearance-skip-reason.ts", command: "npx tsx scripts/test-disappearance-skip-reason.ts", classification: "offline" },
  // Registered 26 Dec 2026, the day after the suite landed: the verdict guard shipped with patch A and ran nowhere,
  // so the one test that pins "a board read closes stored jobs only when its own completeness verdict is complete"
  // was not a CI gate at all.
  { name: "scripts/test-ingest-verdict-guard.ts", command: "npx tsx scripts/test-ingest-verdict-guard.ts", classification: "offline" },
  { name: "scripts/test-backfill-exit-gate.ts", command: "npx tsx scripts/test-backfill-exit-gate.ts", classification: "offline" },
  { name: "scripts/test-expires-at-extension.ts", command: "npx tsx scripts/test-expires-at-extension.ts", classification: "offline" },
  { name: "scripts/test-dead-link-policy.ts", command: "npx tsx scripts/test-dead-link-policy.ts", classification: "offline" },
  // Registered 1 Jan 2027 by the keeper lane: the patch that added this test (company resolve for employer boards)
  // did not add a suite entry, so test-suite-registration failed and the test would have run in no shard. Offline: it
  // reads its own source and asserts on the predicate, no database and no network.
  { name: "scripts/test-company-resolve-employer-boards.ts", command: "npx tsx scripts/test-company-resolve-employer-boards.ts", classification: "offline" },
  { name: "scripts/test-eightfold-adapter.ts", command: "npx tsx scripts/test-eightfold-adapter.ts", classification: "offline" },
  { name: "scripts/test-first-seen-provenance.ts", command: "npx tsx scripts/test-first-seen-provenance.ts", classification: "offline" },
  { name: "scripts/test-ingest-change-detection.ts", command: "npx tsx scripts/test-ingest-change-detection.ts", classification: "offline" },
  // Registered 27 Dec 2026, each run from a clean worktree and exit 0 before it was added here.
  { name: "scripts/test-ingest-fetch-instant-guard.ts", command: "npx tsx scripts/test-ingest-fetch-instant-guard.ts", classification: "offline" },
  { name: "scripts/test-board-seen-all-tiers.ts", command: "npx tsx scripts/test-board-seen-all-tiers.ts", classification: "offline" },
  { name: "scripts/test-job-pool-projection-covers-trigger.ts", command: "npx tsx scripts/test-job-pool-projection-covers-trigger.ts", classification: "offline" },
  { name: "scripts/test-reverify-candidates.ts", command: "npx tsx scripts/test-reverify-candidates.ts", classification: "offline" },
  { name: "scripts/test-shard-carry.ts", command: "npx tsx scripts/test-shard-carry.ts", classification: "offline" },
  { name: "scripts/test-job-function-title-rules.mjs", command: "node scripts/test-job-function-title-rules.mjs", classification: "offline" },
  { name: "scripts/test-job-function-word-categories.mjs", command: "node scripts/test-job-function-word-categories.mjs", classification: "offline" },
  // Registered with the change that added it (24 Dec 2026): the evidence half of the visit index.
  { name: "scripts/test-ingest-evidence-visit-index.ts", command: "npx tsx scripts/test-ingest-evidence-visit-index.ts", classification: "offline" },
  // Registered 23 Dec 2026, all verified by running each one from a clean worktree (exit 0) before adding it. They were
  // gates nobody executed: scripts/test-suite-registration.ts is what keeps the next one from joining them.
  { name: "scripts/test-a11y-fixes.ts", command: "npx tsx scripts/test-a11y-fixes.ts", classification: "offline" },
  { name: "scripts/test-account-delete.ts", command: "npx tsx scripts/test-account-delete.ts", classification: "offline" },
  { name: "scripts/test-account-deletion-anonymize.ts", command: "npx tsx scripts/test-account-deletion-anonymize.ts", classification: "offline" },
  { name: "scripts/test-ai-provider-failure.ts", command: "npx tsx scripts/test-ai-provider-failure.ts", classification: "offline" },
  { name: "scripts/test-api-versioning-policy.ts", command: "npx tsx scripts/test-api-versioning-policy.ts", classification: "offline" },
  { name: "scripts/test-error-budget-policy.ts", command: "npx tsx scripts/test-error-budget-policy.ts", classification: "offline" },
  { name: "scripts/test-ingest-fire-guard.ts", command: "npx tsx scripts/test-ingest-fire-guard.ts", classification: "offline" },
  // The deferred-queue count (1 Jan 2027): a source deferred past the old 1,500 cap kept its count instead of
  // restarting at zero. Registered so the shards run it - a suite that only exists on disk runs nowhere.
  { name: "scripts/test-visit-deferral-count.ts", command: "npx tsx scripts/test-visit-deferral-count.ts", classification: "offline" },
  { name: "scripts/test-named-zone-dates.ts", command: "npx tsx scripts/test-named-zone-dates.ts", classification: "offline" },
  { name: "scripts/test-radar-gc-math.ts", command: "npx tsx scripts/test-radar-gc-math.ts", classification: "offline" },
  { name: "scripts/test-release-versioning-policy.ts", command: "npx tsx scripts/test-release-versioning-policy.ts", classification: "offline" },
  { name: "scripts/test-sql-function-grant-policy.ts", command: "npx tsx scripts/test-sql-function-grant-policy.ts", classification: "offline" },
  { name: "scripts/test-sql-table-rls-policy.ts", command: "npx tsx scripts/test-sql-table-rls-policy.ts", classification: "offline" },
  { name: "scripts/test-subprocessor-inventory.ts", command: "npx tsx scripts/test-subprocessor-inventory.ts", classification: "offline" },
  { name: "scripts/test-suite-runner-integrity.ts", command: "npx tsx scripts/test-suite-runner-integrity.ts", classification: "offline" },
  { name: "scripts/test-suite-registration.ts", command: "npx tsx scripts/test-suite-registration.ts", classification: "offline" },
  { name: "scripts/test-tail-latency-gate.ts", command: "npx tsx scripts/test-tail-latency-gate.ts", classification: "offline" },
  { name: "scripts/test-weak-checks.ts", command: "npx tsx scripts/test-weak-checks.ts", classification: "offline" },
  { name: "scripts/test-xss-sqli-uploads.ts", command: "npx tsx scripts/test-xss-sqli-uploads.ts", classification: "offline" },
  { name: "scripts/test-write-contention.ts", command: "npx tsx scripts/test-write-contention.ts", classification: "offline" },
  { name: "scripts/test-run-watchdog.ts", command: "npx tsx scripts/test-run-watchdog.ts", classification: "offline" },
  { name: "scripts/test-suite-timeout-declarations.ts", command: "npx tsx scripts/test-suite-timeout-declarations.ts", classification: "offline" },
  { name: "scripts/test-ingest-pglite-integration.ts", command: "npx tsx scripts/test-ingest-pglite-integration.ts", classification: "offline", timeout: 240000 },
  { name: "scripts/test-a11y-opening-tag-comments.ts", command: "npx tsx scripts/test-a11y-opening-tag-comments.ts", classification: "offline" },
  { name: "scripts/test-ingest-source-claims.ts", command: "npx tsx scripts/test-ingest-source-claims.ts", classification: "offline" },
  { name: "scripts/test-source-date-legacy-cli.ts", command: "npx tsx scripts/test-source-date-legacy-cli.ts", classification: "offline" },
  { name: "scripts/test-employment-type-ingestion.ts", command: "npx tsx scripts/test-employment-type-ingestion.ts", classification: "offline" },
  { name: "scripts/test-remote-eligibility-fallback.ts", command: "npx tsx scripts/test-remote-eligibility-fallback.ts", classification: "offline" },
  { name: "scripts/test-country-eligibility-and-currency.ts", command: "npx tsx scripts/test-country-eligibility-and-currency.ts", classification: "offline" },
  { name: "scripts/test-trust-acceptance.ts", command: "npx tsx scripts/test-trust-acceptance.ts", classification: "offline" },
  { name: "scripts/test-salary-parser.ts", command: "npx tsx scripts/test-salary-parser.ts", classification: "offline" },
  { name: "scripts/test-ingestion-safety.ts", command: "npx tsx scripts/test-ingestion-safety.ts", classification: "offline" },
  { name: "scripts/test-ingest-regressions.ts", command: "npx tsx scripts/test-ingest-regressions.ts", classification: "offline" },
  { name: "scripts/test-cleanup-scope-gate.ts", command: "npx tsx scripts/test-cleanup-scope-gate.ts", classification: "offline" },
  { name: "scripts/test-backfill-scoring-inputs-mode-gate.ts", command: "npx tsx scripts/test-backfill-scoring-inputs-mode-gate.ts", classification: "offline" },
  { name: "scripts/test-ingest-insert-batch.ts", command: "npx tsx scripts/test-ingest-insert-batch.ts", classification: "offline" },
  { name: "scripts/test-ingest-write-gate.ts", command: "npx tsx scripts/test-ingest-write-gate.ts", classification: "offline" },
  { name: "scripts/test-category-fill.ts", command: "npx tsx scripts/test-category-fill.ts", classification: "offline" },
  { name: "scripts/test-seniority-write.ts", command: "npx tsx scripts/test-seniority-write.ts", classification: "offline" },
  { name: "scripts/test-backfill-drain.ts", command: "npx tsx scripts/test-backfill-drain.ts", classification: "offline" },
  { name: "scripts/test-test-posting-title.ts", command: "npx tsx scripts/test-test-posting-title.ts", classification: "offline" },
  { name: "scripts/test-ingest-heartbeat-wiring.ts", command: "npx tsx scripts/test-ingest-heartbeat-wiring.ts", classification: "offline" },
  { name: "scripts/test-ingest-board-seen-bulk-updates.ts", command: "npx tsx scripts/test-ingest-board-seen-bulk-updates.ts", classification: "offline" },
  { name: "scripts/test-ingest-apply-updates-function.ts", command: "npx tsx scripts/test-ingest-apply-updates-function.ts", classification: "offline" },
  { name: "scripts/test-ingest-expiry-refresh.ts", command: "npx tsx scripts/test-ingest-expiry-refresh.ts", classification: "offline" },
  { name: "scripts/test-board-verify-india.ts", command: "npx tsx scripts/test-board-verify-india.ts", classification: "offline" },
  { name: "scripts/test-jobs-closed-at.ts", command: "npx tsx scripts/test-jobs-closed-at.ts", classification: "offline" },
  { name: "scripts/test-ingest-visit-order-wiring.ts", command: "npx tsx scripts/test-ingest-visit-order-wiring.ts", classification: "offline" },
  { name: "scripts/test-python-night-profile-follows-fire.ts", command: "npx tsx scripts/test-python-night-profile-follows-fire.ts", classification: "offline" },
  { name: "scripts/test-ingest-body-derived-visits.ts", command: "npx tsx scripts/test-ingest-body-derived-visits.ts", classification: "offline" },
  { name: "scripts/test-ingest-run-start-row-wiring.ts", command: "npx tsx scripts/test-ingest-run-start-row-wiring.ts", classification: "offline" },
  { name: "scripts/test-ingest-completed-boards.ts", command: "npx tsx scripts/test-ingest-completed-boards.ts", classification: "offline" },
  { name: "scripts/test-ingest-cancelled-run-close.ts", command: "npx tsx scripts/test-ingest-cancelled-run-close.ts", classification: "offline" },
  { name: "scripts/verify-careerops-port.ts", command: "npx tsx scripts/verify-careerops-port.ts", classification: "offline" },
  { name: "scripts/test-scrape.mjs", command: "node scripts/test-scrape.mjs", classification: "offline" },
  { name: "scripts/test-ingest-summary-blocked-sections.mjs", command: "node scripts/test-ingest-summary-blocked-sections.mjs", classification: "offline" },
  { name: "scripts/test-job-function-pill-map.mjs", command: "node scripts/test-job-function-pill-map.mjs", classification: "offline" },
  { name: "scripts/test-job-function-filter-rpc.mjs", command: "node scripts/test-job-function-filter-rpc.mjs", classification: "offline" },
  { name: "scripts/test-admin-analytics-reads.ts", command: "npx tsx scripts/test-admin-analytics-reads.ts", classification: "offline" },
  { name: "scripts/test-radar-concurrency.ts", command: "npx tsx scripts/test-radar-concurrency.ts", classification: "offline" },
  { name: "scripts/test-radar-refresh-gate.ts", command: "npx tsx scripts/test-radar-refresh-gate.ts", classification: "offline" },
  { name: "scripts/test-account-delete-parallel.ts", command: "npx tsx scripts/test-account-delete-parallel.ts", classification: "offline" },
  { name: "scripts/test-account-export.ts", command: "npx tsx scripts/test-account-export.ts", classification: "offline" },
  { name: "scripts/test-rate-limits.ts", command: "npx tsx scripts/test-rate-limits.ts", classification: "offline" },
  { name: "scripts/test-route-budget.ts", command: "npx tsx scripts/test-route-budget.ts", classification: "offline" },
  { name: "scripts/test-domain-resolution.ts", command: "npx tsx scripts/test-domain-resolution.ts", classification: "offline" },
  { name: "scripts/test-env-guards.ts", command: "npx tsx scripts/test-env-guards.ts", classification: "offline" },
  { name: "scripts/test-sentry-config.ts", command: "npx tsx scripts/test-sentry-config.ts", classification: "offline" },
  { name: "scripts/test-no-hardcoded-stats.ts", command: "npx tsx scripts/test-no-hardcoded-stats.ts", classification: "offline" },
  { name: "scripts/test-cookie-notice.ts", command: "npx tsx scripts/test-cookie-notice.ts", classification: "offline" },
  { name: "scripts/audit-static-a11y.ts", command: "npx tsx scripts/audit-static-a11y.ts", classification: "offline" },
  { name: "scripts/test-fe-static-guards.ts", command: "npx tsx scripts/test-fe-static-guards.ts", classification: "offline" },
  { name: "scripts/test-sitemap-lastmod.ts", command: "npx tsx scripts/test-sitemap-lastmod.ts", classification: "offline" },
  { name: "scripts/test-globe-cleanup.ts", command: "npx tsx scripts/test-globe-cleanup.ts", classification: "offline" },
  { name: "scripts/test-radar-texture-failure.ts", command: "npx tsx scripts/test-radar-texture-failure.ts", classification: "offline" },
  { name: "scripts/test-facet-snapshot-refresh-gate.ts", command: "npx tsx scripts/test-facet-snapshot-refresh-gate.ts", classification: "offline" },
  { name: "scripts/test-category-count-snapshot-refresh.ts", command: "npx tsx scripts/test-category-count-snapshot-refresh.ts", classification: "offline" },
  { name: "scripts/test-admin-audit-log.ts", command: "npx tsx scripts/test-admin-audit-log.ts", classification: "offline" },
  { name: "scripts/test-xss-csp-ai-uploads.ts", command: "npx tsx scripts/test-xss-csp-ai-uploads.ts", classification: "offline" },
  { name: "scripts/test-design-tokens.ts", command: "npx tsx scripts/test-design-tokens.ts", classification: "offline" },
  { name: "scripts/test-redesign-jobs-page.ts", command: "npx tsx scripts/test-redesign-jobs-page.ts", classification: "offline" },
  { name: "scripts/test-jobs-match-percentage.ts", command: "npx tsx scripts/test-jobs-match-percentage.ts", classification: "offline" },
  { name: "scripts/test-public-shell.ts", command: "npx tsx scripts/test-public-shell.ts", classification: "offline" },
  { name: "scripts/test-loggedin-shell.ts", command: "npx tsx scripts/test-loggedin-shell.ts", classification: "offline" },
  { name: "scripts/test-jobs-list-detail.ts", command: "npx tsx scripts/test-jobs-list-detail.ts", classification: "offline" },
  { name: "scripts/test-card-hover-match.ts", command: "npx tsx scripts/test-card-hover-match.ts", classification: "offline" },
  { name: "scripts/test-razorpay-billing.ts", command: "npx tsx scripts/test-razorpay-billing.ts", classification: "offline" },
  { name: "scripts/test-billing-autorenew.ts", command: "npx tsx scripts/test-billing-autorenew.ts", classification: "offline" },
  { name: "scripts/test-profile-rebuild.ts", command: "npx tsx scripts/test-profile-rebuild.ts", classification: "offline" },
  { name: "scripts/test-auth-presentation.ts", command: "npx tsx scripts/test-auth-presentation.ts", classification: "offline" },
  { name: "scripts/test-tracker-resume-rebuild.ts", command: "npx tsx scripts/test-tracker-resume-rebuild.ts", classification: "offline" },
  { name: "scripts/test-tracker-isolation.ts", command: "npx tsx scripts/test-tracker-isolation.ts", classification: "offline" },
  { name: "scripts/test-url-state-assertions.ts", command: "npx tsx scripts/test-url-state-assertions.ts", classification: "offline", needs: ["export"] },
  { name: "scripts/test-production-fixes.ts", command: "npx tsx scripts/test-production-fixes.ts", classification: "offline" },
  { name: "scripts/test-structured-data-validation.ts", command: "npx tsx scripts/test-structured-data-validation.ts", classification: "offline" },
  { name: "scripts/test-openapi-spec.ts", command: "npx tsx scripts/test-openapi-spec.ts", classification: "offline" },
  { name: "scripts/test-filter-predicates.ts", command: "npx tsx scripts/test-filter-predicates.ts", classification: "offline" },
  { name: "scripts/test-keyset-pagination.ts", command: "npx tsx scripts/test-keyset-pagination.ts", classification: "offline" },
  { name: "scripts/test-jobs-detail-polish.ts", command: "npx tsx scripts/test-jobs-detail-polish.ts", classification: "offline" },
  { name: "scripts/test-jobs-service-degraded.ts", command: "npx tsx scripts/test-jobs-service-degraded.ts", classification: "offline" },
  { name: "scripts/test-no-dummy-jobs.ts", command: "npx tsx scripts/test-no-dummy-jobs.ts", classification: "offline" },
  { name: "scripts/test-auth-guard.ts", command: "npx tsx scripts/test-auth-guard.ts", classification: "offline" },
  { name: "scripts/test-request-id.ts", command: "npx tsx scripts/test-request-id.ts", classification: "offline" },
  { name: "scripts/test-prompt5-base.cjs", command: "node scripts/test-prompt5-base.cjs", classification: "offline", needs: ["export"] },
  { name: "scripts/test-admin-bypass-removal.ts", command: "npx tsx scripts/test-admin-bypass-removal.ts", classification: "offline" },
  { name: "scripts/test-pro-unlock-errors.ts", command: "npx tsx scripts/test-pro-unlock-errors.ts", classification: "offline" },
  { name: "scripts/test-job-detail-redesign.ts", command: "npx tsx scripts/test-job-detail-redesign.ts", classification: "offline" },
  { name: "scripts/test-early-applicant-badge.ts", command: "npx tsx scripts/test-early-applicant-badge.ts", classification: "offline" },
  { name: "scripts/test-adapter-structured-salaries.ts", command: "npx tsx scripts/test-adapter-structured-salaries.ts", classification: "offline" },
  { name: "scripts/test-radar-drawer-retry-error.ts", command: "npx tsx scripts/test-radar-drawer-retry-error.ts", classification: "offline" },
  { name: "scripts/test-job-function-filter-bounded.ts", command: "npx tsx scripts/test-job-function-filter-bounded.ts", classification: "offline" },
  { name: "scripts/test-job-function-page-offset.ts", command: "npx tsx scripts/test-job-function-page-offset.ts", classification: "offline" },
  { name: "scripts/test-pricing-header-first-render.ts", command: "npx tsx scripts/test-pricing-header-first-render.ts", classification: "offline" },
  { name: "scripts/test-backfill-salaries.ts", command: "npx tsx scripts/test-backfill-salaries.ts", classification: "offline" },
  { name: "scripts/test-location-country-filter.ts", command: "npx tsx scripts/test-location-country-filter.ts", classification: "offline" },
  { name: "scripts/test-country-detection.ts", command: "npx tsx scripts/test-country-detection.ts", classification: "offline" },
  { name: "scripts/test-top10-why-match.ts", command: "npx tsx scripts/test-top10-why-match.ts", classification: "offline" },
  { name: "scripts/test-free-paywall-ai-gating.ts", command: "npx tsx scripts/test-free-paywall-ai-gating.ts", classification: "offline" },
  { name: "scripts/test-compact-spacing.ts", command: "npx tsx scripts/test-compact-spacing.ts", classification: "offline" },
  { name: "scripts/test-card-menu.ts", command: "npx tsx scripts/test-card-menu.ts", classification: "offline" },
  { name: "scripts/test-interview-pack.ts", command: "npx tsx scripts/test-interview-pack.ts", classification: "offline" },
  { name: "scripts/test-skill-what-if.ts", command: "npx tsx scripts/test-skill-what-if.ts", classification: "offline" },
  { name: "scripts/test-board-ingestion.ts", command: "npx tsx scripts/test-board-ingestion.ts", classification: "offline" },
  { name: "scripts/test-board-discovery.ts", command: "npx tsx scripts/test-board-discovery.ts", classification: "offline" },
  // Row 483, 27 Dec 2026: 240 s, and the number is a policy choice rather than a derivation. The registry weight is
  // 74.39 s, measured in CI on 18 Dec, which is a shard-balancing figure and not a budget - doubling it would invent a
  // cap nobody chose. What the cap is sized against is a local run on 27 Dec: 88 s, one run, 232 checks passed, this
  // box. 240 s is 2.7x that and matches the pglite suite's declaration, so the two heaviest suites are capped the same
  // way for the same reason. A fresh CI measurement may replace both numbers; it will not change the rule.
  { name: "scripts/test-ats-adapters.ts", command: "npx tsx scripts/test-ats-adapters.ts", classification: "offline", timeout: 240000 },
  { name: "scripts/test-detail-backlog-turn.ts", command: "npx tsx scripts/test-detail-backlog-turn.ts", classification: "offline" },
  { name: "scripts/test-known-jobs-preload.ts", command: "npx tsx scripts/test-known-jobs-preload.ts", classification: "offline" },
  { name: "scripts/test-ingest-windows.ts", command: "npx tsx scripts/test-ingest-windows.ts", classification: "offline" },
  { name: "scripts/test-detail-fetch-order.ts", command: "npx tsx scripts/test-detail-fetch-order.ts", classification: "offline" },
  { name: "scripts/test-description-fetch-result.ts", command: "npx tsx scripts/test-description-fetch-result.ts", classification: "offline" },
  { name: "scripts/test-bamboohr-adapter.ts", command: "npx tsx scripts/test-bamboohr-adapter.ts", classification: "offline" },
  { name: "scripts/test-ingest-board-round-trips.ts", command: "npx tsx scripts/test-ingest-board-round-trips.ts", classification: "offline" },
  { name: "scripts/test-smartrecruiters-detail-budget.ts", command: "npx tsx scripts/test-smartrecruiters-detail-budget.ts", classification: "offline" },
  { name: "scripts/test-eightfold-detail-isolation.ts", command: "npx tsx scripts/test-eightfold-detail-isolation.ts", classification: "offline" },
  { name: "scripts/test-backfill-robots-block.ts", command: "npx tsx scripts/test-backfill-robots-block.ts", classification: "offline" },
  { name: "scripts/test-oracle-thin-rules.ts", command: "npx tsx scripts/test-oracle-thin-rules.ts", classification: "offline" },
  { name: "scripts/test-config-drift-baseline.ts", command: "npx tsx scripts/test-config-drift-baseline.ts", classification: "offline" },
  { name: "scripts/test-backfill-deadline-summary.ts", command: "npx tsx scripts/test-backfill-deadline-summary.ts", classification: "offline" },
  { name: "scripts/test-cleanup-workflow-live-guard.ts", command: "npx tsx scripts/test-cleanup-workflow-live-guard.ts", classification: "offline" },
  { name: "scripts/test-ats-pipeline-repair.ts", command: "npx tsx scripts/test-ats-pipeline-repair.ts", classification: "offline" },
  { name: "scripts/test-null-posted-at-ordering.ts", command: "npx tsx scripts/test-null-posted-at-ordering.ts", classification: "offline" },
  { name: "scripts/test-greenhouse-posted-at.ts", command: "npx tsx scripts/test-greenhouse-posted-at.ts", classification: "offline" },
  { name: "scripts/test-ai-tools-panel.ts", command: "npx tsx scripts/test-ai-tools-panel.ts", classification: "offline" },
  { name: "scripts/test-search-track-rate-limits.ts", command: "npx tsx scripts/test-search-track-rate-limits.ts", classification: "offline" },
  { name: "scripts/test-early-access.ts", command: "npx tsx scripts/test-early-access.ts", classification: "offline" },
  { name: "scripts/test-attribution.ts", command: "npx tsx scripts/test-attribution.ts", classification: "offline" },
  { name: "scripts/test-admin-early-access.ts", command: "npx tsx scripts/test-admin-early-access.ts", classification: "offline" },
  { name: "scripts/test-admin-early-access-frontend.ts", command: "npx tsx scripts/test-admin-early-access-frontend.ts", classification: "offline" },
  { name: "scripts/test-stats-and-invite-gate.ts", command: "npx tsx scripts/test-stats-and-invite-gate.ts", classification: "offline" },
  { name: "scripts/test-plan-picker.ts", command: "npx tsx scripts/test-plan-picker.ts", classification: "offline" },
  { name: "scripts/test-plan-quota.ts", command: "npx tsx scripts/test-plan-quota.ts", classification: "offline" },
  { name: "scripts/test-landing-top-artifact.ts", command: "npx tsx scripts/test-landing-top-artifact.ts", classification: "offline" },
  { name: "scripts/test-quota-consume-razorpay.ts", command: "npx tsx scripts/test-quota-consume-razorpay.ts", classification: "offline" },
  { name: "scripts/test-payment-plan-stack-guard.ts", command: "npx tsx scripts/test-payment-plan-stack-guard.ts", classification: "offline" },
  { name: "scripts/test-billing-money-path.ts", command: "npx tsx scripts/test-billing-money-path.ts", classification: "offline" },
  { name: "scripts/test-plan-price-sync.ts", command: "npx tsx scripts/test-plan-price-sync.ts", classification: "offline" },
  { name: "scripts/test-launch-smoke-pricing-probe.ts", command: "npx tsx scripts/test-launch-smoke-pricing-probe.ts", classification: "offline" },
  { name: "scripts/test-netlify-billing.ts", command: "npx tsx scripts/test-netlify-billing.ts", classification: "offline" },
  { name: "scripts/test-billing-webhook-route.ts", command: "npx tsx scripts/test-billing-webhook-route.ts", classification: "offline" },
  { name: "scripts/test-autorenew-persistence.ts", command: "npx tsx scripts/test-autorenew-persistence.ts", classification: "offline" },
  { name: "scripts/test-624v2-probe.ts", command: "npx tsx scripts/test-624v2-probe.ts", classification: "offline" },
  { name: "scripts/test-addon-verify-and-expiry.ts", command: "npx tsx scripts/test-addon-verify-and-expiry.ts", classification: "offline" },
  { name: "scripts/test-razorpay-mode-isolation.ts", command: "npx tsx scripts/test-razorpay-mode-isolation.ts", classification: "offline" },
  { name: "scripts/test-launch-scope-controls.ts", command: "npx tsx scripts/test-launch-scope-controls.ts", classification: "offline" },
  { name: "scripts/test-internal-route-audit.ts", command: "npx tsx scripts/test-internal-route-audit.ts", classification: "offline" },
  { name: "scripts/test-resumes-direct-write-block.ts", command: "npx tsx scripts/test-resumes-direct-write-block.ts", classification: "offline" },
  { name: "scripts/test-onboarding-resume-migration.ts", command: "npx tsx scripts/test-onboarding-resume-migration.ts", classification: "offline" },
  { name: "scripts/test-onboarding-resume-profiles-migration.ts", command: "npx tsx scripts/test-onboarding-resume-profiles-migration.ts", classification: "offline" },
  { name: "scripts/test-policy-pages.ts", command: "npx tsx scripts/test-policy-pages.ts", classification: "offline" },
  { name: "scripts/test-ticker-paging-and-strip.ts", command: "npx tsx scripts/test-ticker-paging-and-strip.ts", classification: "offline" },
  { name: "scripts/test-lock-page-views-insert.ts", command: "npx tsx scripts/test-lock-page-views-insert.ts", classification: "offline" },
  { name: "scripts/test-admin-secret-bypass.ts", command: "npx tsx scripts/test-admin-secret-bypass.ts", classification: "offline" },
  { name: "scripts/test-landing-feature-visuals.ts", command: "npx tsx scripts/test-landing-feature-visuals.ts", classification: "offline" },
  { name: "scripts/test-landing-job-hub-stats.ts", command: "npx tsx scripts/test-landing-job-hub-stats.ts", classification: "offline" },
  { name: "scripts/test-landing-comparison-section.ts", command: "npx tsx scripts/test-landing-comparison-section.ts", classification: "offline" },
  { name: "scripts/test-backfill-company-logos.ts", command: "npx tsx scripts/test-backfill-company-logos.ts", classification: "offline" },
  { name: "scripts/test-company-logos-and-caps.ts", command: "npx tsx scripts/test-company-logos-and-caps.ts", classification: "offline" },
  { name: "scripts/test-logo-resolver-ssrf.ts", command: "npx tsx scripts/test-logo-resolver-ssrf.ts", classification: "offline" },
  { name: "scripts/test-apply-link-checker.ts", command: "npx tsx scripts/test-apply-link-checker.ts", classification: "offline" },
  { name: "scripts/test-ai-fallback-and-cover-letter.ts", command: "npx tsx scripts/test-ai-fallback-and-cover-letter.ts", classification: "offline" },
  { name: "scripts/test-ai-idempotency-replay.ts", command: "npx tsx scripts/test-ai-idempotency-replay.ts", classification: "offline" },
  { name: "scripts/test-global-ai-budget.ts", command: "npx tsx scripts/test-global-ai-budget.ts", classification: "offline" },
  { name: "scripts/test-error-boundaries.ts", command: "npx tsx scripts/test-error-boundaries.ts", classification: "offline" },
  { name: "scripts/test-cover-letter-cache-versioning.ts", command: "npx tsx scripts/test-cover-letter-cache-versioning.ts", classification: "offline" },
  { name: "scripts/test-groq-timeout-circuit-breaker.ts", command: "npx tsx scripts/test-groq-timeout-circuit-breaker.ts", classification: "offline" },
  { name: "scripts/test-web-vitals-analytics.ts", command: "npx tsx scripts/test-web-vitals-analytics.ts", classification: "offline" },
  { name: "scripts/test-failed-events-dead-letter.ts", command: "npx tsx scripts/test-failed-events-dead-letter.ts", classification: "offline" },
  { name: "scripts/test-lint-config.ts", command: "npx tsx scripts/test-lint-config.ts", classification: "offline", timeout: 180000 },
  { name: "scripts/test-security-audit-baseline.ts", command: "npx tsx scripts/test-security-audit-baseline.ts", classification: "offline" },
  { name: "scripts/test-database-safety.ts", command: "npx tsx scripts/test-database-safety.ts", classification: "offline" },
  { name: "scripts/test-10m-schema-step1-fixtures.ts", command: "npx tsx scripts/test-10m-schema-step1-fixtures.ts", classification: "offline" },
  { name: "scripts/test-seo-structured-data.ts", command: "npx tsx scripts/test-seo-structured-data.ts", classification: "offline" },
  { name: "scripts/test-email-unsubscribe.ts", command: "npx tsx scripts/test-email-unsubscribe.ts", classification: "offline" },
  { name: "scripts/test-incremental-ingestion.ts", command: "npx tsx scripts/test-incremental-ingestion.ts", classification: "offline" },
  { name: "scripts/test-identity-and-migration-safety.ts", command: "npx tsx scripts/test-identity-and-migration-safety.ts", classification: "offline" },
  { name: "scripts/test-python-identity-contract.ts", command: "npx tsx scripts/test-python-identity-contract.ts", classification: "offline" },
  { name: "scripts/test-canonical-dedupe-hash.ts", command: "npx tsx scripts/test-canonical-dedupe-hash.ts", classification: "offline" },
  { name: "scripts/test-16a-repair-aware.ts", command: "npx tsx scripts/test-16a-repair-aware.ts", classification: "offline", timeout: 600000 },
  // Adapter and robots tests that back data already shipped: registered here because a test that only
  // runs when someone types it by hand is not a test. All 16 are offline (mock fetches, no network, no DB).
  { name: "scripts/test-careerplug-adapter.ts", command: "npx tsx scripts/test-careerplug-adapter.ts", classification: "offline" },
  { name: "scripts/test-rippling-detail.ts", command: "npx tsx scripts/test-rippling-detail.ts", classification: "offline" },
  { name: "scripts/test-rippling-list-fallback.ts", command: "npx tsx scripts/test-rippling-list-fallback.ts", classification: "offline" },
  { name: "scripts/test-comeet-paylocity-adapters.ts", command: "npx tsx scripts/test-comeet-paylocity-adapters.ts", classification: "offline" },
  { name: "scripts/test-embeddedjson-adapter.ts", command: "npx tsx scripts/test-embeddedjson-adapter.ts", classification: "offline" },
  { name: "scripts/test-htmllist-adapter.ts", command: "npx tsx scripts/test-htmllist-adapter.ts", classification: "offline" },
  { name: "scripts/test-icims-adapter.ts", command: "npx tsx scripts/test-icims-adapter.ts", classification: "offline" },
  { name: "scripts/test-jsonapi-adapter.ts", command: "npx tsx scripts/test-jsonapi-adapter.ts", classification: "offline" },
  { name: "scripts/test-jsonld-adapter.ts", command: "npx tsx scripts/test-jsonld-adapter.ts", classification: "offline" },
  { name: "scripts/test-kula-adapter.ts", command: "npx tsx scripts/test-kula-adapter.ts", classification: "offline" },
  { name: "scripts/test-lock-scraper-metadata.ts", command: "npx tsx scripts/test-lock-scraper-metadata.ts", classification: "offline" },
  { name: "scripts/test-manatal-adapter.ts", command: "npx tsx scripts/test-manatal-adapter.ts", classification: "offline" },
  { name: "scripts/test-polite-fetch-robots-host.ts", command: "npx tsx scripts/test-polite-fetch-robots-host.ts", classification: "offline" },
  { name: "scripts/test-robots-own-hosts.ts", command: "npx tsx scripts/test-robots-own-hosts.ts", classification: "offline" },
  { name: "scripts/test-sitemap-robots.ts", command: "npx tsx scripts/test-sitemap-robots.ts", classification: "offline" },
  { name: "scripts/test-softgarden-adapter.ts", command: "npx tsx scripts/test-softgarden-adapter.ts", classification: "offline" },
  { name: "scripts/test-successfactors-adapter.ts", command: "npx tsx scripts/test-successfactors-adapter.ts", classification: "offline" },
  { name: "scripts/test-board-cursor.ts", command: "npx tsx scripts/test-board-cursor.ts", classification: "offline" },
  { name: "scripts/test-suite-runner-shard-needs.ts", command: "npx tsx scripts/test-suite-runner-shard-needs.ts", classification: "offline" },
  { name: "scripts/test-wpjobs-adapter.ts", command: "npx tsx scripts/test-wpjobs-adapter.ts", classification: "offline" },
  { name: "scripts/test-source-health-freshness.ts", command: "npx tsx scripts/test-source-health-freshness.ts", classification: "offline" },
  { name: "scripts/test-polite-fetch-host-interval.ts", command: "npx tsx scripts/test-polite-fetch-host-interval.ts", classification: "offline" },
  { name: "scripts/test-polite-timing-overrides.ts", command: "npx tsx scripts/test-polite-timing-overrides.ts", classification: "offline" },
  { name: "scripts/test-polite-fetch-retries.ts", command: "npx tsx scripts/test-polite-fetch-retries.ts", classification: "offline" },
  { name: "scripts/test-public-sourcemaps.mjs", command: "node scripts/test-public-sourcemaps.mjs", classification: "offline" },

  // DB-capable suites: read operations (BLOCKED by default unless authorized on test project)
  { name: "scripts/test-enhanced-scoring.ts", command: "npx tsx scripts/test-enhanced-scoring.ts", classification: "db-read", requiresSupabase: true },
  { name: "scripts/test-senior-scoring.ts", command: "npx tsx scripts/test-senior-scoring.ts", classification: "db-read", requiresSupabase: true },
  { name: "scripts/daily-digest-cron.ts --dry", command: "npx tsx scripts/daily-digest-cron.ts --dry", classification: "db-read", requiresSupabase: true },
  { name: "scripts/test-counts.ts", command: "npx tsx scripts/test-counts.ts", classification: "db-read", requiresSupabase: true },
  { name: "scripts/test-company-search.js", command: "node scripts/test-company-search.js", classification: "db-read", requiresSupabase: true },
  { name: "scripts/test-search-clauses.js", command: "node scripts/test-search-clauses.js", classification: "db-read", requiresSupabase: true },
  { name: "scripts/test-multiword-search.ts", command: "npx tsx scripts/test-multiword-search.ts", classification: "db-read", requiresSupabase: true },
  { name: "scripts/test-radar-api.ts", command: "npx tsx scripts/test-radar-api.ts", classification: "db-read", requiresSupabase: true },
  { name: "scripts/test-top10-ranking.ts", command: "npx tsx scripts/test-top10-ranking.ts", classification: "db-read", requiresSupabase: true },
  { name: "scripts/test-task1-top10-complete.ts", command: "npx tsx scripts/test-task1-top10-complete.ts", classification: "db-read", requiresSupabase: true },
  { name: "scripts/verify-guest-jobs-listing.js", command: "node scripts/verify-guest-jobs-listing.js", classification: "db-read", requiresSupabase: true },
  { name: "scripts/verify-paid-data-lock.js", command: "node scripts/verify-paid-data-lock.js", classification: "db-read", requiresSupabase: true },
  { name: "scripts/verify-salaries-clean.ts", command: "npx tsx scripts/verify-salaries-clean.ts", classification: "db-read", requiresSupabase: true },
  { name: "scripts/verify-search-worldwide.js", command: "node scripts/verify-search-worldwide.js", classification: "db-read", requiresSupabase: true },
  { name: "scripts/verify-top10-score-consistency.js", command: "node scripts/verify-top10-score-consistency.js", classification: "db-read", requiresSupabase: true },

  // DB-capable suites: write operations (BLOCKED by default unless authorized on test project)
  { name: "scripts/test-insert.ts", command: "npx tsx scripts/test-insert.ts", classification: "db-write", requiresSupabase: true },
  { name: "scripts/test-admin-suite.ts", command: "npx tsx scripts/test-admin-suite.ts", classification: "db-write", requiresSupabase: true },
  { name: "scripts/verify-account-stats-payment.js", command: "node scripts/verify-account-stats-payment.js", classification: "db-write", requiresSupabase: true },
  { name: "scripts/verify-security-critical2-3.ts", command: "npx tsx scripts/verify-security-critical2-3.ts", classification: "db-write", requiresSupabase: true },

  // DB-capable suites: anonymous write attempt (tests RLS denial; attempts insert/update)
  { name: "scripts/test-filters.ts", command: "npx tsx scripts/test-filters.ts", classification: "db-anon-write-attempt", requiresSupabase: true },
  { name: "scripts/check-plan-regression.mjs --selftest", command: "node scripts/check-plan-regression.mjs --selftest", classification: "offline" },
  { name: "scripts/test-pii-access-log.ts", command: "npx tsx scripts/test-pii-access-log.ts", classification: "offline" },
  { name: "scripts/test-dunning-dispatcher.ts", command: "npx tsx scripts/test-dunning-dispatcher.ts", classification: "offline" },
  { name: "scripts/test-matview-staleness.ts", command: "npx tsx scripts/test-matview-staleness.ts", classification: "offline" },
  { name: "scripts/test-funnel-events.ts", command: "npx tsx scripts/test-funnel-events.ts", classification: "offline" },
  { name: "scripts/test-redundant-index-cleanup.ts", command: "npx tsx scripts/test-redundant-index-cleanup.ts", classification: "offline" },
  // A package.json script removed without anyone noticing is the defect this reads for (#4205 dropped
  // test:autorenew-agreed inside a stack and CI stayed green). Pinned to the export shard on purpose: a card whose diff
  // is only package.json sets the `config` flag, and the export shard is the only script shard such a card runs.
  { name: "scripts/test-npm-script-names.ts", command: "npx tsx scripts/test-npm-script-names.ts", classification: "offline", needs: ["export"] },
  { name: "scripts/test-data-classification.ts", command: "npx tsx scripts/test-data-classification.ts", classification: "offline" },
  { name: "scripts/test-autocomplete-policy.ts", command: "npx tsx scripts/test-autocomplete-policy.ts", classification: "offline" },
  { name: "scripts/test-error-budget.ts", command: "npx tsx scripts/test-error-budget.ts", classification: "offline" },
  { name: "scripts/test-push-notifications-policy.ts", command: "npx tsx scripts/test-push-notifications-policy.ts", classification: "offline" },
  { name: "scripts/test-pbt-sanitizers.ts", command: "npx tsx scripts/test-pbt-sanitizers.ts", classification: "offline" },
  { name: "scripts/test-inbound-replies-policy.ts", command: "npx tsx scripts/test-inbound-replies-policy.ts", classification: "offline" },
  { name: "scripts/test-subprocessors-doc.ts", command: "npx tsx scripts/test-subprocessors-doc.ts", classification: "offline" },
  { name: "scripts/test-vendor-risk-register.ts", command: "npx tsx scripts/test-vendor-risk-register.ts", classification: "offline" },
  { name: "scripts/test-maintainer-handoff.ts", command: "npx tsx scripts/test-maintainer-handoff.ts", classification: "offline" },
  { name: "scripts/test-ato-monitoring-policy.ts", command: "npx tsx scripts/test-ato-monitoring-policy.ts", classification: "offline" },
  { name: "scripts/test-ttfb-slo-policy.ts", command: "npx tsx scripts/test-ttfb-slo-policy.ts", classification: "offline" },
  { name: "scripts/test-bounce-intake-policy.ts", command: "npx tsx scripts/test-bounce-intake-policy.ts", classification: "offline" },
  { name: "scripts/test-request-tracing-policy.ts", command: "npx tsx scripts/test-request-tracing-policy.ts", classification: "offline" },
  { name: "scripts/test-log-retention-doc.ts", command: "npx tsx scripts/test-log-retention-doc.ts", classification: "offline" },
  { name: "scripts/test-cron-failure-visibility.ts", command: "npx tsx scripts/test-cron-failure-visibility.ts", classification: "offline" },
  { name: "scripts/test-workflow-failure-alert.ts", command: "npx tsx scripts/test-workflow-failure-alert.ts", classification: "offline" },
  { name: "scripts/test-funnel-frontend.ts", command: "npx tsx scripts/test-funnel-frontend.ts", classification: "offline" },
  { name: "scripts/test-cron-heartbeat-monitoring.ts", command: "npx tsx scripts/test-cron-heartbeat-monitoring.ts", classification: "offline" },
  { name: "scripts/test-poison-message-handling.ts", command: "npx tsx scripts/test-poison-message-handling.ts", classification: "offline" },
  { name: "scripts/test-dependency-policy.ts", command: "npx tsx scripts/test-dependency-policy.ts", classification: "offline" },
  { name: "scripts/test-migration-index-lock-safety.ts", command: "npx tsx scripts/test-migration-index-lock-safety.ts", classification: "offline" },
  { name: "scripts/test-export-job-function-title-map.ts", command: "npx tsx scripts/test-export-job-function-title-map.ts", classification: "offline" },
  { name: "scripts/test-job-function-tags-follow-column.ts", command: "npx tsx scripts/test-job-function-tags-follow-column.ts", classification: "offline" },
  { name: "scripts/test-facet-counts-exactness.ts", command: "npx tsx scripts/test-facet-counts-exactness.ts", classification: "offline" },
  { name: "scripts/test-retention-policy-consistency.ts", command: "npx tsx scripts/test-retention-policy-consistency.ts", classification: "offline" },
  { name: "scripts/test-banned-user-enforcement.ts", command: "npx tsx scripts/test-banned-user-enforcement.ts", classification: "offline" },
  { name: "scripts/test-no-direct-pg-connections.ts", command: "npx tsx scripts/test-no-direct-pg-connections.ts", classification: "offline" },
  { name: "scripts/test-company-name-writers.ts", command: "npx tsx scripts/test-company-name-writers.ts", classification: "offline" },
  { name: "scripts/test-incident-response-docs.ts", command: "npx tsx scripts/test-incident-response-docs.ts", classification: "offline" },
  { name: "scripts/test-edge-caching-policy.ts", command: "npx tsx scripts/test-edge-caching-policy.ts", classification: "offline" },
  { name: "scripts/test-analyze-bundle.ts", command: "npx tsx scripts/test-analyze-bundle.ts", classification: "offline" },
  { name: "scripts/test-error-banner-announce.ts", command: "npx tsx scripts/test-error-banner-announce.ts", classification: "offline" },
  { name: "scripts/test-layout-thrash.ts", command: "npx tsx scripts/test-layout-thrash.ts", classification: "offline" },
  { name: "scripts/test-canonical-routes.ts", command: "npx tsx scripts/test-canonical-routes.ts", classification: "offline" },
  { name: "scripts/test-heading-order.ts", command: "npx tsx scripts/test-heading-order.ts", classification: "offline" },
  { name: "scripts/test-prefetch-strategy.ts", command: "npx tsx scripts/test-prefetch-strategy.ts", classification: "offline" },
  { name: "scripts/test-loading-announce.ts", command: "npx tsx scripts/test-loading-announce.ts", classification: "offline" },
  { name: "scripts/test-form-error-wiring.ts", command: "npx tsx scripts/test-form-error-wiring.ts", classification: "offline" },
  { name: "scripts/test-route-focus.ts", command: "npx tsx scripts/test-route-focus.ts", classification: "offline" },
  { name: "scripts/test-resilience-posture.ts", command: "npx tsx scripts/test-resilience-posture.ts", classification: "offline" },
  { name: "scripts/test-managed-redis.ts", command: "npx tsx scripts/test-managed-redis.ts", classification: "offline" },
  { name: "scripts/test-edge-kv.ts", command: "npx tsx scripts/test-edge-kv.ts", classification: "offline" },
  { name: "scripts/test-structured-logger.ts", command: "npx tsx scripts/test-structured-logger.ts", classification: "offline" },
  { name: "scripts/test-streaming-policy.ts", command: "npx tsx scripts/test-streaming-policy.ts", classification: "offline" },
  { name: "scripts/test-capacity-headroom-policy.ts", command: "npx tsx scripts/test-capacity-headroom-policy.ts", classification: "offline" },
  { name: "scripts/test-slow-query-review.ts", command: "npx tsx scripts/test-slow-query-review.ts", classification: "offline" },
  { name: "scripts/test-activation-metrics.ts", command: "npx tsx scripts/test-activation-metrics.ts", classification: "offline" },
  { name: "scripts/test-rpc-retry.ts", command: "npx tsx scripts/test-rpc-retry.ts", classification: "offline" },
  { name: "scripts/test-job-archival-policy.ts", command: "npx tsx scripts/test-job-archival-policy.ts", classification: "offline" },
  { name: "scripts/test-reindex-maintenance-policy.ts", command: "npx tsx scripts/test-reindex-maintenance-policy.ts", classification: "offline" },
  { name: "scripts/test-covering-index-policy.ts", command: "npx tsx scripts/test-covering-index-policy.ts", classification: "offline" },
  { name: "scripts/test-not-valid-validate-policy.ts", command: "npx tsx scripts/test-not-valid-validate-policy.ts", classification: "offline" },
  { name: "scripts/test-idempotent-seed-policy.ts", command: "npx tsx scripts/test-idempotent-seed-policy.ts", classification: "offline" },
  { name: "scripts/test-search-path-pinning-policy.ts", command: "npx tsx scripts/test-search-path-pinning-policy.ts", classification: "offline" },
  { name: "scripts/test-analyze-after-ingest-policy.ts", command: "npx tsx scripts/test-analyze-after-ingest-policy.ts", classification: "offline" },
  { name: "scripts/test-analyze-after-ingest-gate.ts", command: "npx tsx scripts/test-analyze-after-ingest-gate.ts", classification: "offline" },
  { name: "scripts/test-analyze-after-ingest-fallback.ts", command: "npx tsx scripts/test-analyze-after-ingest-fallback.ts", classification: "offline" },
  { name: "scripts/test-dead-target-guard.ts", command: "npx tsx scripts/test-dead-target-guard.ts", classification: "offline" },
  { name: "scripts/test-migration-rollback-policy.ts", command: "npx tsx scripts/test-migration-rollback-policy.ts", classification: "offline" },
  { name: "scripts/test-migration-raise-placeholders.ts", command: "npx tsx scripts/test-migration-raise-placeholders.ts", classification: "offline" },
  { name: "scripts/test-pending-apply-markers-policy.ts", command: "npx tsx scripts/test-pending-apply-markers-policy.ts", classification: "offline" },
  { name: "scripts/test-storage-bucket-limits-policy.ts", command: "npx tsx scripts/test-storage-bucket-limits-policy.ts", classification: "offline" },
  { name: "scripts/test-memory-bounds.ts", command: "npx tsx scripts/test-memory-bounds.ts", classification: "offline" },
  { name: "scripts/test-jitter-policy.ts", command: "npx tsx scripts/test-jitter-policy.ts", classification: "offline" },
  { name: "scripts/test-lockfile-entry-integrity.ts", command: "npx tsx scripts/test-lockfile-entry-integrity.ts", classification: "offline" },
  { name: "scripts/test-migration-discipline.ts", command: "npx tsx scripts/test-migration-discipline.ts", classification: "offline" },
  { name: "scripts/test-job-fetch-evidence-schema.ts", command: "npx tsx scripts/test-job-fetch-evidence-schema.ts", classification: "offline" },
  { name: "scripts/test-list-pending-migrations.ts", command: "npx tsx scripts/test-list-pending-migrations.ts", classification: "offline" },
  { name: "scripts/test-hotfix-process-doc.ts", command: "npx tsx scripts/test-hotfix-process-doc.ts", classification: "offline" },
  { name: "scripts/test-concurrency-posture.ts", command: "npx tsx scripts/test-concurrency-posture.ts", classification: "offline" },
  { name: "scripts/test-upstream-streaming-core.ts", command: "npx tsx scripts/test-upstream-streaming-core.ts", classification: "offline" },
  { name: "scripts/test-cross-source-dedupe.ts", command: "npx tsx scripts/test-cross-source-dedupe.ts", classification: "offline" },
  { name: "scripts/test-search-alert-dispatcher.ts", command: "npx tsx scripts/test-search-alert-dispatcher.ts", classification: "offline" },
  { name: "scripts/test-payment-reconciliation.ts", command: "npx tsx scripts/test-payment-reconciliation.ts", classification: "offline" },
  { name: "scripts/payment-copy-claims.ts", command: "npx tsx scripts/payment-copy-claims.ts", classification: "offline" },
  { name: "scripts/test-order-sweep.ts", command: "npx tsx scripts/test-order-sweep.ts", classification: "offline" },
  { name: "scripts/test-outbox-queue.ts", command: "npx tsx scripts/test-outbox-queue.ts", classification: "offline" },
  { name: "scripts/test-row-version-lock.ts", command: "npx tsx scripts/test-row-version-lock.ts", classification: "offline" },
  { name: "scripts/test-mass-assignment-variable-writes.ts", command: "npx tsx scripts/test-mass-assignment-variable-writes.ts", classification: "offline" },
  { name: "scripts/eval-ai-output-golden.ts", command: "npx tsx scripts/eval-ai-output-golden.ts", classification: "offline" },
  { name: "scripts/test-table-comments.ts", command: "npx tsx scripts/test-table-comments.ts", classification: "offline" },
  { name: "scripts/test-touch-updated-at.ts", command: "npx tsx scripts/test-touch-updated-at.ts", classification: "offline" },
  { name: "scripts/test-pg-cron-scheduled-jobs.ts", command: "npx tsx scripts/test-pg-cron-scheduled-jobs.ts", classification: "offline" },
  { name: "scripts/test-flags-registry.ts", command: "npx tsx scripts/test-flags-registry.ts", classification: "offline" },
  { name: "scripts/test-radar-etag.ts", command: "npx tsx scripts/test-radar-etag.ts", classification: "offline" },
  { name: "scripts/test-twelve-factor-evidence.ts", command: "npx tsx scripts/test-twelve-factor-evidence.ts", classification: "offline" },
  { name: "scripts/test-workflow-permissions.ts", command: "npx tsx scripts/test-workflow-permissions.ts", classification: "offline" },
  { name: "scripts/test-readiness.ts", command: "npx tsx scripts/test-readiness.ts", classification: "offline" },
  { name: "scripts/test-admin-mfa-posture.ts", command: "npx tsx scripts/test-admin-mfa-posture.ts", classification: "offline" },
  { name: "scripts/test-gst-invoice.ts", command: "npx tsx scripts/test-gst-invoice.ts", classification: "offline" },
  { name: "scripts/test-prompt-template-versions.ts", command: "npx tsx scripts/test-prompt-template-versions.ts", classification: "offline" },
  { name: "scripts/test-footer-copyright.ts", command: "npx tsx scripts/test-footer-copyright.ts", classification: "offline" },
  { name: "scripts/test-reconciliation.ts", command: "npx tsx scripts/test-reconciliation.ts", classification: "offline" },
  { name: "scripts/test-request-size-limits.ts", command: "npx tsx scripts/test-request-size-limits.ts", classification: "offline" },
  { name: "scripts/test-zoom-reflow.ts", command: "npx tsx scripts/test-zoom-reflow.ts", classification: "offline", needs: ["export"] },
  { name: "scripts/test-pbt-parsers.ts", command: "npx tsx scripts/test-pbt-parsers.ts", classification: "offline" },
  { name: "scripts/test-hover-touch-guards.ts", command: "npx tsx scripts/test-hover-touch-guards.ts", classification: "offline" },
  { name: "scripts/test-source-health-cron.ts", command: "npx tsx scripts/test-source-health-cron.ts", classification: "offline" },
  { name: "scripts/test-inbound-reply-classification.ts", command: "npx tsx scripts/test-inbound-reply-classification.ts", classification: "offline" },
  { name: "scripts/test-error-response-builder.ts", command: "npx tsx scripts/test-error-response-builder.ts", classification: "offline" },
  { name: "scripts/test-index-constraint-inventory.ts", command: "npx tsx scripts/test-index-constraint-inventory.ts", classification: "offline" },
  { name: "scripts/test-feature-flags-system.ts", command: "npx tsx scripts/test-feature-flags-system.ts", classification: "offline" },
  { name: "scripts/test-ai-evals-golden.ts", command: "npx tsx scripts/test-ai-evals-golden.ts", classification: "offline" },
  { name: "scripts/test-ai-provider-abstraction.ts", command: "npx tsx scripts/test-ai-provider-abstraction.ts", classification: "offline" },
  { name: "scripts/test-schema-dump-freshness.ts", command: "npx tsx scripts/test-schema-dump-freshness.ts", classification: "offline" },
  { name: "scripts/test-forms-wiring.ts", command: "npx tsx scripts/test-forms-wiring.ts", classification: "offline" },
  { name: "scripts/test-reconciliation-workflow-wiring.ts", command: "npx tsx scripts/test-reconciliation-workflow-wiring.ts", classification: "offline" },
  { name: "scripts/test-ingest-board-scale.ts", command: "npx tsx scripts/test-ingest-board-scale.ts", classification: "offline" },
  { name: "scripts/test-dead-board-register.ts", command: "npx tsx scripts/test-dead-board-register.ts", classification: "offline" },
  { name: "scripts/test-landing-parity.ts", command: "npx tsx scripts/test-landing-parity.ts", classification: "offline" },
  { name: "scripts/test-custom-domain-types.ts", command: "npx tsx scripts/test-custom-domain-types.ts", classification: "offline" },
  { name: "scripts/test-token-generation-guard.ts", command: "npx tsx scripts/test-token-generation-guard.ts", classification: "offline" },
  { name: "scripts/test-token-budget.ts", command: "npx tsx scripts/test-token-budget.ts", classification: "offline" },
  { name: "scripts/test-navigation-history.ts", command: "npx tsx scripts/test-navigation-history.ts", classification: "offline" },
  { name: "scripts/test-client-schema-coverage.ts", command: "npx tsx scripts/test-client-schema-coverage.ts", classification: "offline" },
  { name: "scripts/test-cache-posture.ts", command: "npx tsx scripts/test-cache-posture.ts", classification: "offline" },
  { name: "scripts/test-statement-timeouts.ts", command: "npx tsx scripts/test-statement-timeouts.ts", classification: "offline" },
  { name: "scripts/test-statement-timeouts-as-live.ts", command: "npx tsx scripts/test-statement-timeouts-as-live.ts", classification: "offline" },
  { name: "scripts/test-lifecycle-cleanup.ts", command: "npx tsx scripts/test-lifecycle-cleanup.ts", classification: "offline" },
  { name: "scripts/test-source-paths-not-ignored.ts", command: "npx tsx scripts/test-source-paths-not-ignored.ts", classification: "offline" },
  { name: "scripts/test-job-expiry-candidates-board-seen.ts", command: "npx tsx scripts/test-job-expiry-candidates-board-seen.ts", classification: "offline" },
  { name: "scripts/test-audit-sweep-db-fe-1.ts", command: "npx tsx scripts/test-audit-sweep-db-fe-1.ts", classification: "offline" },
  { name: "scripts/test-be-sweep-1.ts", command: "npx tsx scripts/test-be-sweep-1.ts", classification: "offline" },
  { name: "scripts/test-tracing-enablement.ts", command: "npx tsx scripts/test-tracing-enablement.ts", classification: "offline" },
  { name: "scripts/test-scheduled-jobs-policy.ts", command: "npx tsx scripts/test-scheduled-jobs-policy.ts", classification: "offline" },
  { name: "scripts/test-onboarding-persistence.ts", command: "npx tsx scripts/test-onboarding-persistence.ts", classification: "offline" },
  { name: "scripts/test-mobile-onboarding-suite.ts", command: "npx tsx scripts/test-mobile-onboarding-suite.ts", classification: "offline" },
  { name: "scripts/test-jobs-pro-descriptions.ts", command: "npx tsx scripts/test-jobs-pro-descriptions.ts", classification: "offline" },
  { name: "scripts/test-pricing-addon-checkout.ts", command: "npx tsx scripts/test-pricing-addon-checkout.ts", classification: "offline" },
  { name: "scripts/test-pricing-plan-checkout.ts", command: "npx tsx scripts/test-pricing-plan-checkout.ts", classification: "offline" },
  { name: "scripts/test-suite-shards.ts", command: "npx tsx scripts/test-suite-shards.ts", classification: "offline" },
  // The tail-cursor mint guard (30 Dec 2026): every `signFeedTailCursor` call site must carry the names it served.
  // Registered here so `npm run test:suite` runs it - a suite that only exists in package.json runs nowhere, and a
  // local pass proves the detector works, not that anything invokes it.
  { name: "scripts/test-feed-cursor-mints.ts", command: "npx tsx scripts/test-feed-cursor-mints.ts", classification: "offline" },
  { name: "scripts/test-careerspage-adapter.ts", command: "npx tsx scripts/test-careerspage-adapter.ts", classification: "offline" },

  // Triage of the 37 script suites that nothing ran (17 Dec 2026). Each one was executed offline
  // (network namespace, no credentials) before it was listed here, and each asserts against real
  // production modules - the netlify handlers, the admin routes, src/lib/api/jobs.ts, the
  // sanitizer - rather than against a copy of the logic kept inside the script. Suites that need a
  // live database, a local PostgreSQL cluster or python deps stay out on purpose; the ones that
  // only exercised their own copy of a rule were left unregistered rather than listed for show.
  // Registering a suite without its entry in scripts/lib/test-guard.cjs would classify it db-write
  // and leave it BLOCKED, which looks green and runs nothing.
  { name: "scripts/test-search-injection-callsite.ts", command: "npx tsx scripts/test-search-injection-callsite.ts", classification: "offline" },
  { name: "scripts/test-shared-rate-limit-fail-closed.ts", command: "npx tsx scripts/test-shared-rate-limit-fail-closed.ts", classification: "offline" },
  { name: "scripts/test-quota-failclosed.ts", command: "npx tsx scripts/test-quota-failclosed.ts", classification: "offline" },
  { name: "scripts/test-country-from-label.ts", command: "npx tsx scripts/test-country-from-label.ts", classification: "offline" },
  { name: "scripts/test-cors.ts", command: "npx tsx scripts/test-cors.ts", classification: "offline" },
  { name: "scripts/test-account-delete-blocked.ts", command: "npx tsx scripts/test-account-delete-blocked.ts", classification: "offline" },
  { name: "scripts/test-health-logging.ts", command: "npx tsx scripts/test-health-logging.ts", classification: "offline" },
  { name: "scripts/test-prompt1-system-fixes.ts", command: "npx tsx scripts/test-prompt1-system-fixes.ts", classification: "offline" },
  { name: "scripts/test-prompt2-security-fixes.ts", command: "npx tsx scripts/test-prompt2-security-fixes.ts", classification: "offline" },
  { name: "scripts/test-multiword-search-semantics.ts", command: "npx tsx scripts/test-multiword-search-semantics.ts", classification: "offline" },
  { name: "scripts/test-redirect-params.ts", command: "npx tsx scripts/test-redirect-params.ts", classification: "offline" },
  { name: "scripts/test-category-rewrite-audit.ts", command: "npx tsx scripts/test-category-rewrite-audit.ts", classification: "offline" },
  { name: "scripts/test-xml-entities.ts", command: "npx tsx scripts/test-xml-entities.ts", classification: "offline" },
  { name: "scripts/test-company-profile-enrichment.ts", command: "npx tsx scripts/test-company-profile-enrichment.ts", classification: "offline" },
  { name: "scripts/test-a11y-main-landmarks.ts", command: "npx tsx scripts/test-a11y-main-landmarks.ts", classification: "offline" },
  { name: "scripts/test-razorpay-pricing-about.ts", command: "npx tsx scripts/test-razorpay-pricing-about.ts", classification: "offline" },
  { name: "scripts/test-query-indexes.ts", command: "npx tsx scripts/test-query-indexes.ts", classification: "offline" },
  { name: "scripts/test-seniority-ts.ts", command: "npx tsx scripts/test-seniority-ts.ts", classification: "offline" },
  { name: "scripts/test-title-arm-word-boundaries.ts", command: "npx tsx scripts/test-title-arm-word-boundaries.ts", classification: "offline" },
  { name: "scripts/test-authz-handlers.ts", command: "npx tsx scripts/test-authz-handlers.ts", classification: "offline" },
];

export interface RunSummary {
  passed: number;
  failed: number;
  skipped: number;
  blocked: number;
  /** Blocked suites that are classified offline: a misconfiguration, and the only kind of block that fails a shard. */
  blockedOffline: number;
  skippedSuites: Array<{ name: string; reason: string }>;
  blockedSuites: Array<{ name: string; reason: string }>;
}

export interface ShardSpec {
  index: number;
  total: number;
}

/**
 * Parses `--shard <index>/<total>` (or `--shard=<index>/<total>`).
 * Returns null when the flag is absent, so the default run stays the full list.
 */
export function parseShard(argv: string[]): ShardSpec | null {
  let raw: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--shard") {
      raw = argv[i + 1];
      break;
    }
    if (arg.startsWith("--shard=")) {
      raw = arg.slice("--shard=".length);
      break;
    }
  }
  if (raw === undefined) return null;

  const match = /^(\d+)\/(\d+)$/.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid --shard value "${raw}"; expected <index>/<total>, for example 1/6`);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`Invalid --shard value "${raw}"; index must be between 1 and total`);
  }
  return { index, total };
}

/**
 * Measured CI suite time, longest first.
 *
 * MEASURED 2026-12-18 from run 50250091045 (#2744): each shard's raw log prints `[PASS] <suite> (Xs)`, and these are
 * the suites that dominate their shard. A declared weight is a measurement, not a fact - test-suite-shards.ts fails
 * once this date is more than WEIGHTS_STALE_AFTER_DAYS old, so a list that was right in December cannot go quietly
 * wrong in March.
 */
export const HEAVY_SUITES: ReadonlyArray<{ name: string; seconds: number }> = [
  { name: "scripts/test-ingest-pglite-integration.ts", seconds: 75.72 },
  { name: "scripts/test-ats-adapters.ts", seconds: 74.39 },
  { name: "scripts/test-careerplug-adapter.ts", seconds: 58.6 },
  { name: "scripts/test-lint-config.ts", seconds: 47.39 },
  { name: "scripts/test-company-logos-and-caps.ts", seconds: 32.84 },
  { name: "scripts/test-successfactors-adapter.ts", seconds: 24.62 },
  { name: "scripts/test-board-cursor.ts", seconds: 26.5 },
  { name: "scripts/test-country-eligibility-and-currency.ts", seconds: 23.64 },
  { name: "scripts/test-launch-scope-controls.ts", seconds: 18.19 },
];
export const HEAVY_SUITES_MEASURED_AT = "2026-12-18";
/** Every suite not on the heavy list: the 864 seconds the three shards spent, minus the declared weights, over the rest. */
export const DEFAULT_SUITE_SECONDS = 1.6;
/** The predicted longest shard may be at most this much longer than the shortest. */
export const MAX_PREDICTED_SPREAD = 1.25;
export const WEIGHTS_STALE_AFTER_DAYS = 90;

/**
 * The suites that read the static export in `out/`, and so can only run in the shard that builds it.
 *
 * They used to land there by arithmetic: the deal put them in the last bucket for the current list, and the workflow
 * says so in a comment. That is an assumption, not a rule - adding one suite to the list re-deals every suite after it,
 * and the 20 Dec gate change did exactly that: `test-zoom-reflow.ts` and `test-url-state-assertions.ts` moved into a
 * shard with no build and hard-failed on a missing `out/`, which reads as "the branch broke two suites" when nothing
 * in the branch touched them. Pinned here so membership stops depending on how many suites exist.
 *
 * The pin is a declared property as well: every suite in this set carries `needs: ["export"]` on its SUITES entry, and
 * `selectShard` places a suite by that declaration. The set stays as the list of who needs it today, so a suite that is
 * in the set but has not been given the field still lands in the export shard - and
 * `scripts/test-suite-runner-shard-needs.ts` fails until the declaration is added.
 */
export const EXPORT_READING_SUITES: ReadonlySet<string> = new Set([
  "scripts/test-zoom-reflow.ts",
  "scripts/test-url-state-assertions.ts",
  // Reads out/ from a server it starts, in a path its current cells do not exercise. Declared anyway: the scan in
  // scripts/test-suite-runner-shard-needs.ts cannot tell an exercised read from an unexercised one, and declaring is
  // cheaper than an allowlist that has to be maintained.
  "scripts/test-prompt5-base.cjs",
  // Does not read out/. Declared anyway, and for the same reason the entry above is: the scan cannot tell which shard a
  // suite must land in, and this one must land where a package.json-only diff runs - a removed npm script is invisible
  // to every other shard, and a package.json diff sets only the `config` flag.
  "scripts/test-npm-script-names.ts",
]);

/**
 * The cap a suite runs under when its SUITES entry declares no `timeout`.
 *
 * It is `scripts/lib/test-guard.cjs:436`, `timeout: suite.timeout || 120000`, and it is the only timeout source in the
 * gate. Restated here as a constant rather than imported because the runner and the guard are different module systems
 * (TypeScript against CommonJS); `scripts/test-suite-timeout-declarations.ts` asserts the two still agree.
 */
export const DEFAULT_SUITE_TIMEOUT_MS = 120000;

/**
 * A suite is heavy when its declared weight is at least this share of the cap it will actually run under.
 *
 * Half is a policy, not a measurement: a suite that spends half its cap on an ordinary day has no room left for the
 * slow day the cap exists for. And an undeclared cap is the one nobody chose - it is a default that happens to be
 * large enough today.
 */
export const HEAVY_WEIGHT_SHARE = 0.5;

export interface TimeoutDeclarationProblem {
  name: string;
  seconds: number;
  effectiveMs: number;
  share: number;
}

/**
 * Suites that are heavy and declare no `timeout` (row 483, 27 Dec 2026).
 *
 * The case this exists for was live on main until tonight: `test-ingest-pglite-integration.ts` is the heaviest suite in
 * the set, and it ran against the 120 s default with nothing in the tree saying the cap was a default. #3889 gave it
 * 180000 and #475 takes it to 240000, so the immediate instance is closed - this is the guard that stops the next one
 * arriving the same way, by a suite growing rather than by anyone deciding.
 *
 * The weight is the registry's, and the registry carries the date it was measured. The message prints that date, so a
 * reader sees "HEAVY_SUITES, measured 2026-12-18" rather than a bare percentage with no basis. Keeping the weights
 * fresh is `test-suite-shards.ts`'s job (`WEIGHTS_STALE_AFTER_DAYS`), not this check's: two staleness rules would
 * disagree eventually, and the one that already exists is the one the shard maths depends on.
 *
 * The check fails on "undeclared and heavy", never on "slow": a suite that declares a timeout is a decision, whatever
 * the number, and this function has nothing to say about it.
 */
export function timeoutDeclarationProblems(
  suites: ReadonlyArray<{ name: string; timeout?: number }>,
  weights: ReadonlyArray<{ name: string; seconds: number }> = HEAVY_SUITES,
  measuredAt: string = HEAVY_SUITES_MEASURED_AT
): { problems: TimeoutDeclarationProblem[]; basis: string } {
  const problems: TimeoutDeclarationProblem[] = [];
  for (const suite of suites) {
    if (suite.timeout) continue;
    const declared = weights.find((weight) => weight.name === suite.name);
    if (!declared) continue;
    const effectiveMs = suite.timeout || DEFAULT_SUITE_TIMEOUT_MS;
    const share = (declared.seconds * 1000) / effectiveMs;
    if (share >= HEAVY_WEIGHT_SHARE) {
      problems.push({ name: suite.name, seconds: declared.seconds, effectiveMs, share });
    }
  }
  return { problems, basis: `HEAVY_SUITES, measured ${measuredAt}` };
}

/** Seconds a suite is expected to take, from the declared weights. */
export function suiteWeightSeconds(name: string): number {
  const declared = HEAVY_SUITES.find((heavy) => heavy.name === name);
  return declared ? declared.seconds : DEFAULT_SUITE_SECONDS;
}

/**
 * The slice of suites this shard owns; the whole list when no shard is given.
 *
 * Longest-processing-time, because name order has nothing to do with cost: round-robin over an alphabetical list put
 * four suites worth 197 seconds into one 424-second shard purely because their names happened to share a residue.
 *
 * Every suite is sorted by declared weight, longest first (name breaks ties), and dealt to whichever shard is
 * currently predicted to finish first. The heaviest three therefore land in three different shards, and the cheap
 * suites then top up whichever shard is behind rather than being spread by name. Membership is deterministic for a
 * given list and weights, and independent of array order.
 *
 * Which suites run is unchanged - this decides which job runs each one, and every registered suite still runs once.
 */
export function needsExport(suite: { name: string; needs?: readonly string[] }): boolean {
  return (suite.needs ?? []).includes("export") || EXPORT_READING_SUITES.has(suite.name);
}

export function selectShard<T extends { name: string; needs?: readonly string[] }>(suites: T[], shard: ShardSpec | null): T[] {
  if (!shard) return suites;
  const ordered = [...suites].sort((a, b) => {
    const weight = suiteWeightSeconds(b.name) - suiteWeightSeconds(a.name);
    if (weight !== 0) return weight;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  const buckets: T[][] = Array.from({ length: shard.total }, () => []);
  const load = new Array<number>(shard.total).fill(0);

  // The suites that declare the export need go to the last shard first, whatever the arithmetic would have done.
  const lastShard = shard.total - 1;
  for (const suite of ordered) {
    if (!needsExport(suite)) continue;
    buckets[lastShard].push(suite);
    load[lastShard] += suiteWeightSeconds(suite.name);
  }

  for (const suite of ordered) {
    if (needsExport(suite)) continue;
    let target = 0;
    for (let index = 1; index < shard.total; index++) {
      if (load[index] < load[target]) target = index;
    }
    buckets[target].push(suite);
    load[target] += suiteWeightSeconds(suite.name);
  }

  return buckets[shard.index - 1];
}

function main() {
  let shard: ShardSpec | null = null;
  try {
    shard = parseShard(process.argv.slice(2));
  } catch (error) {
    console.error(`[suite-runner] ${(error as Error).message}`);
    process.exit(2);
  }

  const selected = selectShard(SUITES, shard);
  if (shard) {
    console.log(
      `SHARD ${shard.index}/${shard.total}: ${selected.length} of ${SUITES.length} registered suites`
    );
    if (selected.length === 0) {
      // A shard that owns nothing would report green without running anything.
      console.error(`[suite-runner] shard ${shard.index}/${shard.total} selected no suites; refusing to pass`);
      process.exit(2);
    }
  }

  // Row 483: a heavy suite with no declared timeout runs against a default nobody chose. Fail before spending the
  // shard, so the message is the first thing in the log rather than the last.
  const timeoutCheck = timeoutDeclarationProblems(SUITES);
  if (timeoutCheck.problems.length > 0) {
    for (const problem of timeoutCheck.problems) {
      console.error(
        `[suite-runner] ${problem.name}: ${problem.seconds} s measured (${timeoutCheck.basis}) is ` +
          `${Math.round(problem.share * 100)}% of its ${problem.effectiveMs} ms effective cap, and its SUITES entry ` +
          `declares no timeout`
      );
    }
    console.error(
      `[suite-runner] ${timeoutCheck.problems.length} suite(s) are heavy and undeclared: declare a timeout, or the ` +
        `slow CI day times them out with nothing in the tree saying why`
    );
    process.exit(1);
  }

  const summary: RunSummary = executeSuiteList(selected, {
    allowlist: TEST_PROJECT_ALLOWLIST,
    customDenied: DENIED_PROJECT_REFS,
  });
  if (shard) {
    console.log(
      `SHARD ${shard.index}/${shard.total} SUMMARY: ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped, ${summary.blocked} blocked (${summary.blockedOffline} of them offline)`
    );
  }
  if (summary.failed > 0) {
    process.exit(1);
  }
  // A blocked OFFLINE suite means the run proved nothing for a suite that needed nothing to run: the suite is not really
  // offline, or its guard entry is wrong. A db-capable suite blocked in a job with no database is the system working as
  // designed and stays green - do not widen this to `blocked`, or every build reddens for twenty suites that cannot run
  // here by design.
  if (summary.blockedOffline > 0) {
    console.error(`[suite-runner] ${summary.blockedOffline} offline-classified suite(s) were BLOCKED; they needed no target`);
    process.exit(1);
  }
}

// Only invoke main when executed directly as script entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main();
}
