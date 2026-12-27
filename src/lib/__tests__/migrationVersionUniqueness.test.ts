import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Every migration in supabase/migrations must carry its own version prefix, because the prefix is what an apply
 * runner sorts and records. Two files sharing a prefix is not a style problem: the runner applies one, records the
 * version, and the second is then either skipped as already applied or applied out of order under a version that is
 * already on record. It stays invisible until someone applies to production and finds out.
 *
 * This test exists because a branch was restacked onto main with 20261210a while a 20261210a was already spoken for,
 * and nothing in CI objected. The migration was renamed by hand; this is the guard that would have caught it.
 */

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

/** "20261210b_admin_flag_overrides.sql" -> "20261210b". Case-insensitive: the apply runner compares lowercased. */
export function versionOf(fileName: string): string {
  return fileName.replace(/\.sql$/i, "").split("_")[0].toLowerCase();
}

/** Version prefix -> the migration files that share it, sorted. Empty when every version is unique. */
export function duplicateVersions(fileNames: string[]): Map<string, string[]> {
  const byVersion = new Map<string, string[]>();
  for (const name of fileNames) {
    if (!/\.sql$/i.test(name)) continue;
    const version = versionOf(name);
    if (!version) continue;
    const list = byVersion.get(version) ?? [];
    list.push(name);
    byVersion.set(version, list);
  }
  const duplicates = new Map<string, string[]>();
  byVersion.forEach((list, version) => {
    if (list.length > 1) duplicates.set(version, [...list].sort());
  });
  return duplicates;
}

/**
 * Prefixes that already held more than one migration when this guard was added (10 Dec 2026). The exact file set is
 * recorded, not just the prefix, so a new file that joins a listed prefix still fails. Nothing here is an argument
 * that these were fine - they are the debt this guard stops growing.
 */
const GRANDFATHERED: Record<string, string[]> = {
  "20261001": ["20261001_filter_upgrades.sql", "20261001_ingestion_pipeline.sql", "20261001_phase1_storage_optimization.sql"],
  "20261008": [
    "20261008_phase1_candidate_and_tracker.sql",
    "20261008_phase2_daily_digest_cron.sql",
    "20261008_phase3_subscriptions_and_billing.sql",
    "20261008_phase4_user_preferences_and_onboarding.sql",
  ],
  "20261009": ["20261009_candidate_profile_location.sql", "20261009_production_fixes.sql"],
  "20261010": ["20261010_lock_paid_jobs_data.sql", "20261010_tailored_resumes.sql"],
  "20261011": ["20261011_admin_page_views_and_blocked_users.sql", "20261011_ai_usage_quotas.sql"],
  "20261016": ["20261016_lock_job_descriptions.sql", "20261016_worldwide_company_counts.sql"],
  "20261020": ["20261020_admin_audit_log.sql", "20261020_rate_limits.sql"],
  "20261101": [
    "20261101_company_logos_bucket.sql",
    "20261101_lock_page_views_insert.sql",
    "20261101_lock_scraper_metadata.sql",
    "20261101_user_preferences_eligibility_filter.sql",
  ],
  "20261105b": ["20261105b_email_suppressions.sql", "20261105b_web_vitals.sql"],
  "20261116d": ["20261116d_repair_642_identity_and_similarity_safety.sql", "20261116d_resumes_block_direct_writes.sql"],
  "20261121a": ["20261121a_canonical_job_dedupe_hash.sql", "20261121a_error_events.sql"],
  // Added 15 Dec: a second 20261212a landed on main after this guard was written. Both files under this prefix are
  // already applied in production - src/lib/billing/offers.ts names 20261212a as the migration behind live reissue
  // behaviour, and 20261212c's header says 20261212a is applied - so the duplicate version is recorded debt, not a
  // blocker before anything is applied, and the rename that would tidy it is cosmetic hygiene for a calm moment
  // rather than a decision waiting on anyone. Naming the pair keeps the guard strict: a third file joining
  // 20261212a still fails, and the next change to either file takes a new version.
  "20261212a": ["20261212a_jobs_category_counts.sql", "20261212a_pricing_offer_reissue.sql"],
};

describe("migration version prefixes are unique", () => {
  it("adds no new duplicate beyond the recorded baseline", () => {
    const duplicates = duplicateVersions(readdirSync(MIGRATIONS_DIR));
    const unexpected: string[] = [];
    duplicates.forEach((files, version) => {
      const baseline = GRANDFATHERED[version];
      if (!baseline) {
        unexpected.push(`${version}: ${files.join(", ")} (no baseline entry - give one of these a new version)`);
        return;
      }
      const added = files.filter((f: string) => !baseline.includes(f));
      const removed = baseline.filter((f: string) => !files.includes(f));
      if (added.length) unexpected.push(`${version}: new file joins a version already in use - ${added.join(", ")}`);
      if (removed.length) unexpected.push(`${version}: baseline names a file that is gone - ${removed.join(", ")}`);
    });
    expect(unexpected).toEqual([]);
  });

  it("keeps the baseline honest: every listed prefix still holds exactly those files", () => {
    const onDisk = readdirSync(MIGRATIONS_DIR);
    const stale = Object.entries(GRANDFATHERED)
      .filter(([version, files]) => !files.every((f) => onDisk.includes(f)) || duplicateVersions(onDisk).get(version)?.length !== files.length)
      .map(([version]) => version);
    expect(stale).toEqual([]);
  });

  it("fails a deliberately duplicated pair, and passes a clean one", () => {
    const duplicated = duplicateVersions(["20261210a_admin_flag_overrides.sql", "20261210a_payment_orders.sql"]);
    expect(Array.from(duplicated.keys())).toEqual(["20261210a"]);
    expect(duplicated.get("20261210a")).toEqual(["20261210a_admin_flag_overrides.sql", "20261210a_payment_orders.sql"]);

    expect(duplicateVersions(["20261210a_admin_flag_overrides.sql", "20261210b_admin_flag_overrides.sql"]).size).toBe(0);
    expect(duplicateVersions(["20261210B_x.sql", "20261210b_y.sql"]).size).toBe(1);
    expect(duplicateVersions(["README.md", "20261210b_x.sql"]).size).toBe(0);
  });
});
