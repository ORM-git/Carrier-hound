import { describe, expect, it } from "vitest";
import { describePlan, isHotPath, planShards, FULL_MATRIX, SMALL_DIFF_MAX_FILES } from "../shardPlan";

describe("isHotPath", () => {
  it("catches the directories where a red run hides least", () => {
    expect(isHotPath("src/app/jobs/page.tsx")).toBe(true);
    expect(isHotPath("src/lib/jobs/service.ts")).toBe(true);
    expect(isHotPath("src/middleware.ts")).toBe(true);
    expect(isHotPath("src/lib/security/netlifyTwinRateLimit.ts")).toBe(true);
    expect(isHotPath("scripts/ingest.ts")).toBe(true);
    expect(isHotPath("supabase/migrations/20261212a.sql")).toBe(true);
    expect(isHotPath("package-lock.json")).toBe(true);
    expect(isHotPath(".github/workflows/ci.yml")).toBe(true);
  });

  it("leaves ordinary files alone, and does not match a hot path by accident", () => {
    expect(isHotPath("docs/runbooks.md")).toBe(false);
    expect(isHotPath("src/components/Footer.tsx")).toBe(false);
    expect(isHotPath("src/middleware.test.ts")).toBe(false);
    expect(isHotPath("scripts/ingest-cleanup.ts")).toBe(true);
    expect(isHotPath("scripts/test-ingest-fixture.ts")).toBe(false);
  });
});

describe("planShards", () => {
  it("runs the full matrix when the changed files are unknown: cheaper only on evidence", () => {
    const p = planShards(null);
    expect(p.mode).toBe("full");
    expect(p.suiteShards).toEqual([1, 2, 3, 4, 5, 6]);
    expect(p.unitShards).toEqual([1, 2, 3]);
  });

  it("drops to two shards for a small, cool diff", () => {
    const p = planShards(["docs/runbooks.md", "src/components/Footer.tsx"]);
    expect(p.mode).toBe("small");
    expect(p.suiteShards).toEqual([1, 2]);
    expect(p.unitShards).toEqual([1, 2]);
  });

  it("keeps the full matrix the moment one hot path is in the diff", () => {
    const p = planShards(["docs/runbooks.md", "src/app/jobs/page.tsx"]);
    expect(p.mode).toBe("full");
    expect(p.hotPaths).toEqual(["src/app/jobs/page.tsx"]);
    expect(p.suiteShards).toHaveLength(FULL_MATRIX.suite);
  });

  it("keeps the full matrix for a large cool diff", () => {
    const files = Array.from({ length: SMALL_DIFF_MAX_FILES + 1 }, (_, i) => `docs/page-${i}.md`);
    expect(planShards(files).mode).toBe("full");
  });

  it("is at the threshold, not over it, at exactly the limit", () => {
    const files = Array.from({ length: SMALL_DIFF_MAX_FILES }, (_, i) => `docs/page-${i}.md`);
    expect(planShards(files).mode).toBe("small");
  });

  it("treats an empty diff as unknown rather than small, and duplicates as one file", () => {
    // A committed pull request with no changed files almost always means the diff did not resolve.
    expect(planShards([]).mode).toBe("full");
    expect(planShards(["docs/a.md", "docs/a.md"]).fileCount).toBe(1);
    expect(planShards(["./docs/a.md"]).fileCount).toBe(1);
  });

  it("never produces a shard list that skips a number", () => {
    for (const input of [null, [], ["docs/a.md"], ["src/app/jobs/page.tsx"]]) {
      const p = planShards(input as any);
      expect(p.suiteShards).toEqual(Array.from({ length: p.suiteTotal }, (_, i) => i + 1));
      expect(p.unitShards).toEqual(Array.from({ length: p.unitTotal }, (_, i) => i + 1));
    }
  });

  it("says which shards ran in one line", () => {
    expect(describePlan(planShards(["docs/a.md"]))).toContain("script-suites 2/2");
    expect(describePlan(planShards(null))).toContain("script-suites 6/6");
  });
});
