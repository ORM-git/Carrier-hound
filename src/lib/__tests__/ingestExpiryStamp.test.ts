/**
 * The ingest's own board sweep stamps expired_at and expiry_reason (27 Dec 2026).
 *
 * cleanup has written both since 25 Dec. The two other paths that expire rows - the python lane and the ingest's board
 * sweep - wrote the reason without the instant, and neither. The sweep is the one that takes most of the cohort,
 * because a row a complete read did not list never reaches cleanup at all: cleanup's own comment says so. So the
 * largest group of expired rows was the one group with no reason on it, and an audit over the 29-31 Dec cohort could
 * not say which rows went honestly or by which rule.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { expiryStamp } from "../../../scripts/ingest";
import { EXPIRY_REASON_BUCKETS, expiryReasonBucket, INGEST_SWEEP_BUCKET } from "@/lib/jobs/expiryReason";

describe("the bucket vocabulary", () => {
  it("places each cleanup sentence in one bucket, and an unknown reason is still an expiry", () => {
    expect(expiryReasonBucket("last_seen_at (2026-12-01) < cutoff (7d unseen)")).toBe("unseen");
    expect(expiryReasonBucket("posted_at (2026-10-01) < cutoff (45d max age)")).toBe("max-age");
    expect(expiryReasonBucket("expires_at (2026-12-20) < now")).toBe("expires_at");
    expect(expiryReasonBucket("something nobody has seen before")).toBe("expires_at");
  });

  it("gives the ingest sweep the unseen bucket, because absence from a complete read is the unseen rule", () => {
    expect(INGEST_SWEEP_BUCKET).toBe("unseen");
    expect(EXPIRY_REASON_BUCKETS).toContain(INGEST_SWEEP_BUCKET);
  });
});

describe("the stamp", () => {
  it("carries the instant and the bucket, in the same update as the expiry itself", () => {
    const now = "2026-12-27T02:10:08.313Z";
    expect(expiryStamp(now, true)).toEqual({ expired_at: now, expiry_reason: "unseen" });
  });

  it("writes nothing at all when the columns are absent, so a database without them still expires", () => {
    // The stamp rides in the update that expires the row: a rejected column would fail the whole PATCH and stop the
    // sweep from expiring anything, which is the opposite of what an audit column is for.
    expect(expiryStamp("2026-12-27T02:10:08.313Z", false)).toEqual({});
  });

  it("probes for both columns rather than assuming them", () => {
    const source = fs.readFileSync(new URL("../../../scripts/ingest.ts", import.meta.url), "utf8");
    expect(source).toMatch(/from\('jobs'\)\.select\('expired_at, expiry_reason'\)/);
    expect(source).toMatch(/hasExpiryStampColumns = !expiryStampErr/);
  });

  it("is written by all three of the ingest's expiry statements", () => {
    const source = fs.readFileSync(new URL("../../../scripts/ingest.ts", import.meta.url), "utf8");
    const sites = source.match(/\.\.\.expiryStamp\(/g) ?? [];
    expect(sites.length, "an ingest expiry statement that does not carry the stamp").toBe(3);
    // And the three statements still expire in one shape: the stamp rides beside them, it does not replace them.
    expect(source.match(/is_active: false, status: 'expired', expires_at: /g)?.length).toBeGreaterThanOrEqual(3);
  });
});
