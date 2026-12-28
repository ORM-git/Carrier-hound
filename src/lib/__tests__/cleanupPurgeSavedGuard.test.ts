import { afterEach, describe, expect, it, vi } from "vitest";
import { runJobCleanup } from "../../../scripts/cleanup";

/**
 * A purge must not delete a job a reader holds.
 *
 * 23 Dec 2026. This path DELETES the row (`supabase.from('jobs').delete()`), it does not archive, and the two foreign
 * keys into jobs(id) behave differently:
 *   - saved_jobs.job_id is ON DELETE CASCADE, so the saved row goes with the job and the entry holds nothing else. The
 *     reader's list silently loses a job they chose.
 *   - applications.job_id is ON DELETE SET NULL, so the application survives but stops naming the job it was made
 *     against. The tracker keeps a row the reader can no longer open.
 * Both are protected now: a row a person put there is not cleanup's to delete.
 *
 * The guard is in the selection, not in the database, so it is testable without a database: the fake answers the
 * candidate read, the two reader-hold lookups and the delete, and the assertions are about which ids reach the delete.
 *
 * Every cell runs with a PROVEN board read, because the purge has two guards now and this file is about the second one:
 * a board whose last read was complete and did not list the row. Without that, the first guard would hold the rows back
 * and these cells would pass for the wrong reason.
 */

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

const EVIDENCE = { source: "greenhouse", board: "acme", complete: true, completeness_reason: "complete", finished_at: daysAgo(1) };

type HoldOpts = {
  saved?: string[];
  applied?: string[];
  savedError?: any;
  appliedError?: any;
  /** Every page comes back full, so the paging loop has to stop on its own bound. */
  alwaysFullPage?: boolean;
};

function fakeClient(candidates: Array<Record<string, unknown>>, opts: HoldOpts = {}) {
  const deleted: string[] = [];
  const filters: string[] = [];
  let expiryServed = false;
  const supabase: any = {
    rpc: async () => ({ data: [], error: null }),
    from(table: string) {
      if (table === "job_fetch_evidence") {
        const chain: any = {
          select: () => chain,
          gte: () => chain,
          in: () => chain,
          order: () => chain,
          range: async () => ({ data: [EVIDENCE], error: null }),
        };
        return chain;
      }
      if (table === "saved_jobs" || table === "applications") {
        const held = (table === "saved_jobs" ? opts.saved : opts.applied) ?? [];
        const err = table === "saved_jobs" ? opts.savedError : opts.appliedError;
        const chain: any = {
          select: () => chain,
          in: () => chain,
          is: (col: string, val: unknown) => {
            filters.push(`${table}.${col}=${String(val)}`);
            return chain;
          },
          order: () => chain,
          range: async (from: number, to: number) => {
            if (err) return { data: null, error: err };
            if (opts.alwaysFullPage) {
              return { data: Array.from({ length: to - from + 1 }, (_, i) => ({ job_id: `filler-${from + i}` })), error: null };
            }
            return { data: held.slice(from, to + 1).map((job_id) => ({ job_id })), error: null };
          },
        };
        return chain;
      }
      return {
        select: () => {
          const chain: any = {
            eq: () => chain,
            or: () => chain,
            is: () => chain,
            not: () => chain,
            gt: () => chain,
            lt: () => chain,
            order: () => chain,
            range: async () => ({ data: [], error: null }),
            // Served once: the read asks for the null phase and then the dated phase, and a fake that answered the
            // same candidates twice would hand the same rows to the purge twice.
            limit: async () => {
              if (expiryServed) return { data: [], error: null };
              expiryServed = true;
              return { data: candidates, error: null };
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
        delete: () => ({
          in: async (_col: string, ids: string[]) => {
            deleted.push(...ids);
            return { error: null };
          },
        }),
      };
    },
  };
  return { supabase, deleted, filters };
}

let logged: string[] = [];
const capture = () => {
  logged = [];
  const push = (...args: any[]) => { logged.push(args.map(String).join(" ")); };
  vi.spyOn(console, "log").mockImplementation(push);
  vi.spyOn(console, "warn").mockImplementation(push);
  vi.spyOn(console, "error").mockImplementation(push);
};

const row = (id: string) => ({
  id,
  title: `Role ${id}`,
  company: "Acme",
  source: "greenhouse",
  source_id: "greenhouse:acme",
  last_seen_at: daysAgo(30),
  status: "expired",
});

describe("the purge skips jobs a reader holds", () => {
  afterEach(() => vi.restoreAllMocks());

  it("a job saved through the app survives a purge on a board with a proven read", async () => {
    capture();
    const { supabase, deleted } = fakeClient([row("saved-1"), row("unsaved-2")], { saved: ["saved-1"] });
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(deleted, "only the row no reader holds may be deleted").toEqual(["unsaved-2"]);
    expect(result.permanentlyDeleted).toBe(1);
    expect(result.purgeSkippedReaderHeld).toBe(1);
    // One expiry read: the fixture's first page is short, and a short page is the end of the set (26 Dec 2026).
    expect(result.expiryPagesRead, "a short null page hands over to one dated read, so two reads").toBe(2);
  });

  it("a job the reader applied to survives too, which is the row a SET NULL only half saves", async () => {
    capture();
    const { supabase, deleted } = fakeClient([row("applied-1"), row("unsaved-2")], { applied: ["applied-1"] });
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(deleted).toEqual(["unsaved-2"]);
    expect(result.purgeSkippedReaderHeld).toBe(1);
  });

  it("a failed lookup deletes nothing, and says so", async () => {
    capture();
    const { supabase, deleted } = fakeClient([row("saved-1"), row("unsaved-2")], {
      savedError: { message: "statement timeout" },
    });
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(deleted, "we could not tell which rows are held, so we delete none of them").toEqual([]);
    expect(result.permanentlyDeleted).toBe(0);
    expect(result.failures.map((f) => f.stage)).toContain("purge-held");
  });

  it("reads tombstones as not held: the lookup filters deleted_at", async () => {
    capture();
    const { supabase, filters } = fakeClient([row("saved-1")], { saved: ["saved-1"] });
    await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(filters).toContain("saved_jobs.deleted_at=null");
    expect(filters).toContain("applications.deleted_at=null");
  });

  it("pages the lookup, so a full first page is not the end of the answer", async () => {
    capture();
    // 500 filler rows fill the first page; the row that matters is on the second. A one-shot read would have stopped
    // at the page boundary and deleted it.
    const filler = Array.from({ length: 500 }, (_, i) => `filler-${i}`);
    const { supabase, deleted } = fakeClient([row("saved-late"), row("unsaved-2")], { saved: [...filler, "saved-late"] });
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(deleted, "a held row past the first page is still held").toEqual(["unsaved-2"]);
    expect(result.purgeSkippedReaderHeld).toBe(1);
  });

  it("stops the purge when the lookup runs past its row bound instead of trusting a capped answer", async () => {
    capture();
    const { supabase, deleted } = fakeClient([row("saved-1")], { alwaysFullPage: true });
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(deleted).toEqual([]);
    expect(result.failures.map((f) => f.stage)).toContain("purge-held");
    expect(result.failures.map((f) => f.message).join(" ")).toContain("capped answer is not a complete one");
  });

  it("does not purge at all when the board read is unproven, whatever the reader holds", async () => {
    capture();
    // The first guard, in the same file so the two are read together: no proven read, nothing deleted, and the
    // reader-hold lookup is not even reached.
    const { supabase, deleted } = fakeClient([row("unsaved-2")], {});
    const supabaseNoEvidence: any = {
      ...supabase,
      from(table: string) {
        if (table === "job_fetch_evidence") {
          const chain: any = { select: () => chain, gte: () => chain, in: () => chain, order: () => chain, range: async () => ({ data: [], error: null }) };
          return chain;
        }
        return supabase.from(table);
      },
    };
    const result = await runJobCleanup(supabaseNoEvidence, { dryRun: false, skipUnseenCheck: true });

    expect(deleted).toEqual([]);
    expect(result.purgeRowsShielded).toBe(1);
  });
});
