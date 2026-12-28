import { describe, expect, it } from "vitest";
import { expiryCandidateOrFilter, expiryReasonBucket, runJobCleanup, summariseExpiry } from "../../../scripts/cleanup";

/**
 * The cleanup dry run is a decision aid: the owner reads it before deciding whether to re-enable cleanup.
 *
 * Two things it must get right, and they are the two things that went wrong on 19 Dec 2026:
 *
 * 1. The candidate predicate is ONE definition. The dry run and the live run used to build the filter themselves, so a
 *    dry run could describe a candidate set the live run would never read. The count below is asserted to be the same
 *    predicate string the live read sends, not merely a similar one.
 * 2. The backlog is a COUNT. Paging through 300,000 candidates to count them is what hit the database's two-minute
 *    statement timeout at about row 189,000 and failed both stages of the run.
 */

const HOUR = 60 * 60 * 1000;
const now = Date.now();

const windowFor = (skipUnseenCheck: boolean) => ({
  nowIso: new Date(now).toISOString(),
  unseenCutoff: new Date(now - 7 * 24 * HOUR).toISOString(),
  postedCutoff: new Date(now - 45 * 24 * HOUR).toISOString(),
  usablePostedFloor: new Date(now - 1825 * 24 * HOUR).toISOString(),
  skipUnseenCheck,
});

describe("expiryCandidateOrFilter", () => {
  it("carries the 45-day rule with the usable-window guard, so a placeholder date never enters the set", () => {
    const filter = expiryCandidateOrFilter(windowFor(false));
    expect(filter).toContain("and(posted_at.lt.");
    expect(filter).toContain(",posted_at.gte.");
  });

  it("drops the unseen rule only when the safety check says so, and keeps expires_at either way", () => {
    expect(expiryCandidateOrFilter(windowFor(false))).toContain("last_seen_at.lt.");
    expect(expiryCandidateOrFilter(windowFor(true))).not.toContain("last_seen_at.lt.");
    expect(expiryCandidateOrFilter(windowFor(true))).toContain("expires_at.lt.");
  });
});

/** Records the predicate strings a run sends, separately for reads and for head counts. */
function recordingClient() {
  const readFilters: string[] = [];
  const purgeReadFilters: string[] = [];
  const countFilters: string[] = [];

  const empty = { data: [], error: null };
  const readChain: any = {
    order: () => readChain,
    is: () => readChain,
    not: () => readChain,
    gt: () => readChain,
    or: () => readChain,
    limit: async () => empty,
    range: async () => empty,
  };
  const purgeChain: any = {
    order: () => purgeChain,
    limit: async () => empty,
    range: async () => empty,
  };
  const counted = (filter: string) => {
    countFilters.push(filter);
    const node: any = {
      then: (resolve: (value: any) => any) => resolve({ count: 7, error: null }),
      eq: () => node,
      or: () => node,
      lt: () => node,
    };
    return node;
  };

  const supabase: any = {
    from: () => ({
      select: (_columns: string, options?: { count?: string; head?: boolean }) => {
        if (options?.head) {
          return {
            eq: () => ({ or: (filter: string) => counted(filter) }),
            or: (filter: string) => counted(filter),
          };
        }
        return {
          eq: () => ({
            or: (filter: string) => {
              readFilters.push(filter);
              return readChain;
            },
          }),
          or: (filter: string) => {
            purgeReadFilters.push(filter);
            return { lt: () => purgeChain };
          },
        };
      },
      update: () => ({ in: async () => ({ error: null }) }),
      delete: () => ({ in: async () => ({ error: null }) }),
    }),
  };

  return { supabase, readFilters, purgeReadFilters, countFilters };
}

const normalise = (filter: string) => filter.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "<timestamp>");

describe("the dry run counts the same candidate set the live run reads", () => {
  it("sends the live read's expiry predicate to the count, so the two numbers cannot drift", async () => {
    const live = recordingClient();
    await runJobCleanup(live.supabase, { skipUnseenCheck: true });
    const dry = recordingClient();
    await runJobCleanup(dry.supabase, { dryRun: true, skipUnseenCheck: true });

    // Two reads, not one: the walk asks for the never-seen phase and then the dated phase, and the base predicate is
    // the same on both. This is the extra request per run the phase protocol costs, seen from the predicate side.
    const livePredicate = normalise(live.readFilters[0]);
    expect(live.readFilters.map(normalise), "one predicate per phase read").toEqual([livePredicate, livePredicate]);
    expect(dry.readFilters.map(normalise)).toEqual([livePredicate, livePredicate]);
    // The backlog count is that same predicate again, not a restatement of the rules.
    expect(normalise(dry.countFilters[0])).toBe(livePredicate);
  });

  it("does the same for the purge stage", async () => {
    const live = recordingClient();
    await runJobCleanup(live.supabase, { skipUnseenCheck: true });
    const dry = recordingClient();
    await runJobCleanup(dry.supabase, { dryRun: true, skipUnseenCheck: true });

    expect(live.purgeReadFilters).toHaveLength(1);
    // The purge is gated on the row's board read now, so the dry run loads the same evidence the live run does: without
    // it its number would be a candidate count, not what a live run would actually delete (23 Dec).
    expect(dry.purgeReadFilters).toHaveLength(1);
    expect(normalise(dry.purgeReadFilters[0])).toBe(normalise(live.purgeReadFilters[0]));
    expect(normalise(dry.countFilters[1])).toBe(normalise(live.purgeReadFilters[0]));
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
