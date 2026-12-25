import { describe, expect, it } from "vitest";
import { expiryReasonBucket, runJobCleanup } from "../../../scripts/cleanup";

/**
 * An expired row must say WHY it went (owner, 25 Dec 2026).
 *
 * 520,854 rows reach their expiry date on 29 Dec 2026, and the cleanup's guarded gate means the drop will be a mix of
 * reasons by design: rows expired on evidence, and rows shielded by an absent read that then fall through to the age
 * rules. The reason was computed in `decideExpiry` and only logged, so after the drop nothing in the database could
 * tell a row that went honestly from one that was lost.
 *
 * These cells drive the real `runJobCleanup` against a fake and read the UPDATE PAYLOADS, not the log: the fact has to
 * be in the write, in the same update that sets `status = 'expired'`, or it does not exist after the run.
 */

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

/** A corpus of `total` active rows past the 45-day max age, served 1,000 at a time, with every update payload kept. */
function fakeCorpus(total: number, rowsIn?: any[]) {
  const updates: Array<{ ids: string[]; payload: Record<string, any> }> = [];
  const rows = rowsIn ?? Array.from({ length: total }, (_, i) => ({
    id: `job-${i}`,
    title: `Role ${i}`,
    company: "Acme",
    source: "greenhouse",
    source_type: "ats",
    last_seen_at: daysAgo(90),
    posted_at: daysAgo(90),
    expires_at: null,
  }));

  const readChain: any = {
    order: () => readChain,
    or: () => readChain,
    is: () => readChain,
    gt: () => readChain,
    range: async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }),
    limit: async () => ({ data: rows, error: null }),
  };

  // An accepted read for every family in the corpus: complete, and inside the unseen window. Without it the gate
  // shields every row and the unseen bucket can never be exercised.
  const evidenceChain = () => {
    const evidenceRows = Array.from(new Set(rows.map((r: any) => String(r.source_id ?? "").split(/[:\-]/)[0]).filter(Boolean)))
      .map((source) => ({ source, board: null, complete: true, completeness_reason: null, finished_at: daysAgo(0) }));
    const chain: any = {
      gte: () => chain,
      in: () => chain,
      order: () => chain,
      range: async () => ({ data: evidenceRows, error: null }),
      limit: async () => ({ data: evidenceRows, error: null }),
    };
    return { select: () => chain };
  };

  const seen: string[] = [];
  const supabase: any = {
    from: (table: string) => { seen.push(`from:${table}`); return table === "job_fetch_evidence" ? evidenceChain() : ({
      select: (_columns: string, options?: { count?: string; head?: boolean }) => {
        if (options?.head) {
          const counted: any = {
            then: (resolve: (value: any) => any) => resolve({ count: rows.length, error: null }),
            eq: () => counted,
            or: () => counted,
            lt: () => counted,
          };
          return counted;
        }
        return {
          eq: () => ({ or: () => readChain }),
          or: () => ({
            lt: () => ({
              order: () => ({
                range: async () => ({ data: [], error: null }),
                limit: async () => ({ data: [], error: null }),
              }),
            }),
          }),
        };
      },
      update: (payload: Record<string, any>) => ({
        in: async (_column: string, ids: string[]) => {
          updates.push({ ids, payload });
          return { error: null };
        },
      }),
      delete: () => ({ in: async () => ({ error: null }) }),
    }); },
  };
  return { supabase, updates, rows, seen };
}

describe("every expired row carries the reason it went", () => {
  it("writes expired_at and expiry_reason in the same update that sets status = expired", async () => {
    const { supabase, updates } = fakeCorpus(450);
    const before = Date.now();
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });
    expect(result.markedExpired).toBe(450);
    expect(updates.length).toBeGreaterThan(0);

    for (const { payload } of updates) {
      // The reason is not optional: a row expired without it is the state this change exists to prevent.
      expect(payload.status).toBe("expired");
      expect(payload.expiry_reason, "a row was expired without a reason").toBe("max-age");
      const stamped = Date.parse(String(payload.expired_at));
      expect(Number.isNaN(stamped), "expired_at is not a timestamp").toBe(false);
      expect(stamped).toBeGreaterThanOrEqual(before - 1000);
    }
  });

  it("stamps each row exactly once, and the ids cover the whole set", async () => {
    const { supabase, updates, rows } = fakeCorpus(450);
    await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });
    const written = updates.flatMap((u) => u.ids);
    expect(written).toHaveLength(rows.length);
    expect(new Set(written).size).toBe(rows.length);
    // One reason in this corpus, so the writes are still chunked at 200 rather than split per row.
    expect(updates.map((u) => u.ids.length)).toEqual([200, 200, 50]);
  });

  it("a dry run writes nothing at all, which is what makes the stamp a live-run fact", async () => {
    const { supabase, updates } = fakeCorpus(50);
    await runJobCleanup(supabase, { dryRun: true, skipUnseenCheck: true });
    expect(updates).toHaveLength(0);
  });

  it("the bucket the column stores is the bucket the dry-run summary already counts", () => {
    // The column and the dry run's table must agree, or the 29/30 Dec query and the pre-run estimate describe
    // different things. These are decideExpiry's own reason strings.
    expect(expiryReasonBucket("last_seen_at (2026-11-01) < cutoff")).toBe("unseen");
    expect(expiryReasonBucket("posted_at (2026-10-01) < cutoff")).toBe("max-age");
    expect(expiryReasonBucket("expires_at (2026-12-01) < now")).toBe("expires_at");
  });
});
