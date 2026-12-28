import { describe, expect, it } from "vitest";
import { cleanupExitCode, runJobCleanup } from "../../../scripts/cleanup";

/**
 * Owner, 18 Dec (his own dry run): a failed cleanup reported success. Every query failure was logged and swallowed, and
 * the --cleanup-only path printed "Cleanup complete" and exited 0, so a timeout over 196,000 rows went green in the
 * workflow. These cases make a stage fail on purpose - the happy path is covered elsewhere and proves nothing here.
 */

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

type Failure = { message: string } | null;

function fakeClient(opts: { expiryError?: Failure; purgeError?: Failure; deleteError?: Failure } = {}) {
  const expired = [
    { id: "job-1", title: "Role 1", company: "Acme", source: "greenhouse", source_type: "ats", last_seen_at: daysAgo(90), posted_at: daysAgo(90), expires_at: null },
  ];
  const purged = [
    // source_id + a complete evidence row below, because the purge now has two guards in front of the delete and this
    // file is about what happens AFTER them: a row with no proven read, or a row a reader holds, never reaches the
    // delete, so a fake without those two facts would test the guards instead of the failure it names.
    { id: "job-9", title: "Old role", company: "Acme", source: "greenhouse", source_id: "greenhouse:acme", last_seen_at: daysAgo(60), status: "expired" },
  ];
  const evidence = { source: "greenhouse", board: "acme", complete: true, completeness_reason: "complete", finished_at: daysAgo(1) };
  // The expiry read now takes up to two calls - the never-seen phase, then the dated phase - before the purge read
  // gets the chain, so the fake counts reads rather than remembering one "served" flag. Serving the purge rows to the
  // dated phase is what made the purge failure disappear from the failures list.
  let reads = 0;
  let rangeServed = false;

  const supabase: any = {
    from: (table?: string) => {
      if (table === "job_fetch_evidence") {
        const chain: any = { select: () => chain, gte: () => chain, in: () => chain, order: () => chain, range: async () => ({ data: [evidence], error: null }) };
        return chain;
      }
      if (table === "saved_jobs" || table === "applications") {
        // Nobody holds these rows: the guard passes them through, so the cells below are about the purge itself.
        const chain: any = { select: () => chain, in: () => chain, is: () => chain, order: () => chain, range: async () => ({ data: [], error: null }) };
        return chain;
      }
      return ({
      select: () => {
        const chain: any = {
          eq: () => chain,
          or: () => chain,
          is: () => chain,
          not: () => chain,
          gt: () => chain,
          lt: () => chain,
          order: () => chain,
          range: async () => {
            if (!rangeServed) {
              rangeServed = true;
              return opts.expiryError ? { data: null, error: opts.expiryError } : { data: expired, error: null };
            }
            return { data: [], error: null };
          },
          limit: async () => {
            reads += 1;
            if (reads === 1) {
              return opts.expiryError ? { data: null, error: opts.expiryError } : { data: expired, error: null };
            }
            // The dated phase: this corpus has no never-seen rows, so the null phase's short page hands over to an
            // empty dated page and the set ends there.
            if (reads === 2) return { data: [], error: null };
            // The purge read is the one that runs after the expiry drain has finished both phases.
            return opts.purgeError ? { data: null, error: opts.purgeError } : { data: purged, error: null };
          },
        };
        return chain;
      },
      update: () => ({
        in: (_column: string, ids: string[]) => {
          const node: any = { lt: () => node, lte: () => node, gte: () => node, eq: () => node, select: async () => ({ data: ids.map((id) => ({ id })), error: null }) };
          return node;
        },
      }),
      delete: () => ({ in: async () => ({ error: opts.deleteError ?? null }) }),
      });
    },
  };
  return supabase;
}

describe("a cleanup that did not do its job says so", () => {
  it("a failed expiry query is a failure, not a log line", async () => {
    const result = await runJobCleanup(fakeClient({ expiryError: { message: "canceling statement due to statement timeout" } }), {
      dryRun: false,
      skipUnseenCheck: true,
    });
    expect(result.failures.map((f) => f.stage)).toContain("select-expired");
    expect(cleanupExitCode(result)).toBe(1);
  });

  it("a failed purge delete is a failure", async () => {
    const result = await runJobCleanup(fakeClient({ deleteError: { message: "delete timed out" } }), {
      dryRun: false,
      skipUnseenCheck: true,
    });
    expect(result.failures.map((f) => f.stage)).toContain("delete-purge");
    expect(cleanupExitCode(result)).toBe(1);
  });

  it("a half-done run is a failure even when the other half succeeded", async () => {
    // The decision the owner asked to have stated: the expiry read failed but the purge ran and deleted. Half the job
    // is not a success with a warning - that is precisely the shape that reported green over 196,000 untouched rows.
    const result = await runJobCleanup(fakeClient({ expiryError: { message: "timeout" } }), {
      dryRun: false,
      skipUnseenCheck: true,
    });
    expect(result.failures.length).toBeGreaterThan(0);
    expect(cleanupExitCode(result)).toBe(1);
  });

  it("a run that did its work reports no failures and exits zero", async () => {
    const result = await runJobCleanup(fakeClient(), { dryRun: false, skipUnseenCheck: true });
    expect(result.failures).toEqual([]);
    // One read, because this fixture's page is short and a short page is the end of the set (26 Dec 2026). The count
    // comes from the read itself: the fake serves its purge rows on the next call on the same chain, so a runaway
    // expiry loop would be handed those and look like an ordinary second stage.
    expect(result.expiryPagesRead, "a short null page hands over to one dated read, so two reads").toBe(2);
    expect(cleanupExitCode(result)).toBe(0);
  });
});
