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
    { id: "job-9", title: "Old role", company: "Acme", source: "greenhouse", last_seen_at: daysAgo(60), status: "expired" },
  ];
  let expiryServed = false;
  let purgeServed = false;

  const supabase: any = {
    // The purge asks saved_jobs which of its candidates a reader kept. Nothing is saved in these cases, so the answer
    // is empty and each case tests the failure it names.
    from: (table?: string) =>
      table === "saved_jobs"
        ? { select: () => ({ in: () => ({ is: async () => ({ data: [], error: null }) }) }) }
        : ({
      select: () => {
        const chain: any = {
          eq: () => chain,
          or: () => chain,
          is: () => chain,
          gt: () => chain,
          lt: () => chain,
          order: () => chain,
          range: async () => {
            if (!expiryServed) {
              expiryServed = true;
              return opts.expiryError ? { data: null, error: opts.expiryError } : { data: expired, error: null };
            }
            return { data: [], error: null };
          },
          limit: async () => {
            // The purge read is the one that runs after the expiry read has already been served once.
            if (!expiryServed) {
              expiryServed = true;
              return opts.expiryError ? { data: null, error: opts.expiryError } : { data: expired, error: null };
            }
            if (!purgeServed) {
              purgeServed = true;
              return opts.purgeError ? { data: null, error: opts.purgeError } : { data: purged, error: null };
            }
            return { data: [], error: null };
          },
        };
        return chain;
      },
      update: () => ({ in: async () => ({ error: null }) }),
      delete: () => ({ in: async () => ({ error: opts.deleteError ?? null }) }),
    }),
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
    expect(cleanupExitCode(result)).toBe(0);
  });
});
