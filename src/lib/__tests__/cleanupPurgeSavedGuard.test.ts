import { afterEach, describe, expect, it, vi } from "vitest";
import { runJobCleanup } from "../../../scripts/cleanup";

/**
 * A purge must not delete a job a reader saved.
 *
 * 23 Dec 2026. public.archive_expired_jobs archives the row and deletes it, and saved_jobs.job_id is ON DELETE
 * CASCADE: the saved row goes with it and the entry holds nothing else, so the reader's list silently loses a job they
 * chose. applications.job_id is SET NULL and keeps its own copy, which is why applications were never at risk and
 * nobody noticed this one.
 *
 * The guard is in the selection, not in the database function, so it can be tested without a database: the fake below
 * answers the candidate read, the saved_jobs lookup and the delete, and the assertions are about which ids reach the
 * delete.
 */

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

function fakeClient(candidates: Array<{ id: string }>, savedIds: string[]) {
  const deleted: string[] = [];
  const supabase: any = {
    from(table: string) {
      if (table === "saved_jobs") {
        const chain: any = {
          select: () => chain,
          in: () => chain,
          is: async () => ({ data: savedIds.map((job_id) => ({ job_id })), error: null }),
        };
        return chain;
      }
      return {
        select: () => {
          const chain: any = {
            eq: () => chain,
            or: () => chain,
            is: () => chain,
            gt: () => chain,
            lt: () => chain,
            order: () => chain,
            range: async () => ({ data: [], error: null }),
            // The expiry read comes first and finds nothing; the purge read is the one that returns candidates.
            limit: async () => ({ data: candidates, error: null }),
          };
          return chain;
        },
        update: () => ({ in: async () => ({ error: null }) }),
        delete: () => ({
          in: async (_col: string, ids: string[]) => {
            deleted.push(...ids);
            return { error: null };
          },
        }),
      };
    },
  };
  return { supabase, deleted };
}

let logged: string[] = [];
const capture = () => {
  logged = [];
  const push = (...args: any[]) => { logged.push(args.map(String).join(" ")); };
  vi.spyOn(console, "log").mockImplementation(push);
  vi.spyOn(console, "warn").mockImplementation(push);
  vi.spyOn(console, "error").mockImplementation(push);
};

describe("the purge skips jobs a reader saved", () => {
  afterEach(() => vi.restoreAllMocks());

  it("hands the delete only the unsaved candidate, and counts the one it kept", async () => {
    capture();
    const candidates = [
      { id: "saved-1", title: "Saved role", company: "Acme", source: "greenhouse", last_seen_at: daysAgo(30), status: "expired" },
      { id: "unsaved-2", title: "Unsaved role", company: "Acme", source: "greenhouse", last_seen_at: daysAgo(30), status: "expired" },
    ];
    const { supabase, deleted } = fakeClient(candidates, ["saved-1"]);
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(deleted).toEqual(["unsaved-2"]);
    expect(result.permanentlyDeleted).toBe(1);
    expect(result.purgeSkippedSaved).toBe(1);
    expect(logged.join("\n")).toContain("[Purge Skip] 1 job(s) kept because a reader saved them");
  });

  it("purges normally when nothing is saved", async () => {
    capture();
    const candidates = [
      { id: "a", title: "A", company: "Acme", source: "greenhouse", last_seen_at: daysAgo(30), status: "expired" },
      { id: "b", title: "B", company: "Acme", source: "greenhouse", last_seen_at: daysAgo(30), status: "expired" },
    ];
    const { supabase, deleted } = fakeClient(candidates, []);
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(deleted.sort()).toEqual(["a", "b"]);
    expect(result.permanentlyDeleted).toBe(2);
    expect(result.purgeSkippedSaved).toBeUndefined();
    expect(logged.join("\n")).not.toContain("[Purge Skip]");
  });

  it("deletes nothing when the saved-job lookup fails, rather than guessing", async () => {
    capture();
    const candidates = [{ id: "a", title: "A", company: "Acme", source: "greenhouse", last_seen_at: daysAgo(30), status: "expired" }];
    const { supabase, deleted } = fakeClient(candidates, []);
    // The saved_jobs read errors: the run cannot tell which rows are saved, so it must not delete any.
    const failing: any = {
      ...supabase,
      from(table: string) {
        if (table === "saved_jobs") {
          const chain: any = { select: () => chain, in: () => chain, is: async () => ({ data: null, error: { message: "relation does not exist" } }) };
          return chain;
        }
        return supabase.from(table);
      },
    };
    const result = await runJobCleanup(failing, { dryRun: false, skipUnseenCheck: true });

    expect(deleted).toEqual([]);
    expect(result.failures.some((f) => f.stage === "select-purge")).toBe(true);
  });

  it("counts the skip in a dry run, so the number the owner reads is what a live run would delete", async () => {
    capture();
    const window = [
      { id: "saved-1", title: "Saved role", company: "Acme", source: "greenhouse", last_seen_at: daysAgo(30), status: "expired" },
      { id: "unsaved-2", title: "Unsaved role", company: "Acme", source: "greenhouse", last_seen_at: daysAgo(30), status: "expired" },
    ];
    // A dry run counts the backlog (head count) and then reads the window a live run would take.
    const supabase: any = {
      from(table: string) {
        if (table === "saved_jobs") {
          const chain: any = { select: () => chain, in: () => chain, is: async () => ({ data: [{ job_id: "saved-1" }], error: null }) };
          return chain;
        }
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          or: () => chain,
          is: () => chain,
          gt: () => chain,
          lt: () => chain,
          order: () => chain,
          limit: async () => ({ data: window, error: null }),
          then: (resolve: any) => resolve({ data: null, count: 2, error: null }),
        };
        return chain;
      },
    };
    const result = await runJobCleanup(supabase, { dryRun: true, skipUnseenCheck: true });
    const out = logged.join("\n");
    expect(result.purgeSkippedSaved).toBe(1);
    expect(out).toContain("[Purge Skip] 1 job(s) kept because a reader saved them");
    expect(out).toContain("minus the 1 a reader saved");
    expect(out).toContain("a run takes about 1 until the backlog clears");
  });
});
