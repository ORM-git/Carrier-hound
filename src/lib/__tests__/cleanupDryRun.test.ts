import { describe, expect, it } from "vitest";
import { drainPages, expiryReasonBucket, summariseExpiry } from "../../../scripts/cleanup";

/**
 * The cleanup dry run is a decision aid: the owner reads it before deciding whether to re-enable cleanup.
 * On 13 Dec 2026 the corpus held 11,073 active jobs past the unseen cutoff and the capped read would have
 * reported 1,000, so the number he acted on would have been a tenth of the truth.
 */
describe("drainPages", () => {
  const makePages = (total: number, pageSize = 1000) => {
    const calls: Array<[number, number]> = [];
    const build = async (from: number, to: number) => {
      calls.push([from, to]);
      const rows = Array.from({ length: Math.max(0, Math.min(pageSize, total - from)) }, (_, i) => ({ id: from + i }));
      return { data: rows, error: null };
    };
    return { build, calls };
  };

  it("reads every page instead of stopping at 1,000 rows", async () => {
    const { build, calls } = makePages(11073);
    const { rows, error } = await drainPages<any>(build);
    expect(error).toBeNull();
    expect(rows).toHaveLength(11073);
    expect(calls.length).toBe(12); // 11 full pages and a short one
  });

  it("stops on a short page, so a set smaller than one page costs one request", async () => {
    const { build, calls } = makePages(42);
    const { rows } = await drainPages<any>(build);
    expect(rows).toHaveLength(42);
    expect(calls).toEqual([[0, 999]]);
  });

  it("returns what it read when a page fails, rather than pretending it saw everything", async () => {
    const build = async (from: number) => (from === 0
      ? { data: Array.from({ length: 1000 }, (_, i) => ({ id: i })), error: null }
      : { data: null, error: { message: "boom" } });
    const { rows, error } = await drainPages<any>(build);
    expect(rows).toHaveLength(1000);
    expect(error?.message).toBe("boom");
  });
});

describe("expiryReasonBucket", () => {
  it("classifies the three rules by the reason the expiry pass writes", () => {
    expect(expiryReasonBucket("last_seen_at (2026-12-05) < cutoff (7d unseen)")).toBe("unseen");
    expect(expiryReasonBucket("posted_at (2026-10-01) < cutoff (45d max age)")).toBe("max-age");
    expect(expiryReasonBucket("expires_at (2026-12-01) < now")).toBe("expires_at");
  });
});

describe("summariseExpiry", () => {
  it("counts by source and rule, largest first, so the table leads with what matters", () => {
    const rows = summariseExpiry([
      { source: "arbeitnow", expiration_reason: "last_seen_at (x) < y (7d unseen)" },
      { source: "arbeitnow", expiration_reason: "last_seen_at (x) < y (7d unseen)" },
      { source: "amazon", expiration_reason: "last_seen_at (x) < y (7d unseen)" },
      { source: "amazon", expiration_reason: "posted_at (x) < y (45d max age)" },
      { source: "jobspy", expiration_reason: "expires_at (x) < now" },
    ]);
    expect(rows).toEqual([
      { source: "amazon", rows: 2, unseen: 1, maxAge: 1, expiresAt: 0 },
      { source: "arbeitnow", rows: 2, unseen: 2, maxAge: 0, expiresAt: 0 },
      { source: "jobspy", rows: 1, unseen: 0, maxAge: 0, expiresAt: 1 },
    ]);
  });

  it("falls back to source_type, then unknown, so no row is dropped from the total", () => {
    const rows = summariseExpiry([
      { source_type: "ats", expiration_reason: "last_seen_at (x)" },
      { expiration_reason: "last_seen_at (x)" },
    ]);
    expect(rows.map((r) => r.source).sort()).toEqual(["ats", "unknown"]);
    expect(rows.reduce((n, r) => n + r.rows, 0)).toBe(2);
  });
});
