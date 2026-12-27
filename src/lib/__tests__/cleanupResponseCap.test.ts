import { afterEach, describe, expect, it, vi } from "vitest";
import { API_MAX_ROWS_PER_RESPONSE, MAX_EXPIRY_ROWS_PER_RUN, runJobCleanup } from "../../../scripts/cleanup";

/**
 * A capped response is not the end of the set.
 *
 * 23 Dec 2026. PostgREST carries at most `max_rows = 1000` rows in one response and applies that to setof-returning
 * RPCs, so `job_expiry_candidates` asked for 10,000 rows answers with 1,000. The read used to compare that response
 * against `p_limit` (10,000), conclude the set had ended, and log "reached the end of the set" over a corpus of
 * 439,839 rows. A live run then reported a completeness it could not know it had.
 *
 * The cells below drive the function path with a fake RPC, so they are about what the run concludes from a response
 * size, not about the database.
 */

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

/** Rows the board guard preserves: ATS, seen today, posted long ago. None of them is a write, so the fake stays small. */
function preservedRows(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `job-${i}`,
    title: `Role ${i}`,
    company: "Acme",
    source: "greenhouse",
    source_type: "ats",
    last_seen_at: daysAgo(0),
    posted_at: daysAgo(400),
    expires_at: null,
  }));
}

function fakeRpcClient(rows: any[]) {
  const asked: Array<{ name: string; args: any }> = [];
  const supabase: any = {
    rpc: async (name: string, args: any) => {
      asked.push({ name, args });
      if (name !== "job_expiry_candidates") return { data: null, error: null };
      // The walk the SQL does since 27 Dec: the null block by id, then the dated rows on (last_seen_at, id). A call
      // with no cursor arguments is the old six-argument call and reads the head.
      const nullsDone = args?.p_nulls_done === true;
      const afterId = args?.p_after_id ?? null;
      const afterSeen = args?.p_after_last_seen_at ?? null;
      // The function orders by (last_seen_at nulls first, id) before it limits; the walk is only exact if the fake
      // does too, or a cursor built from a lexicographic id skips rows the order would have served.
      const ordered = [...rows].sort((a, b) => {
        const ap = a.last_seen_at ?? null;
        const bp = b.last_seen_at ?? null;
        if (ap === bp) return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
        if (ap === null) return -1;
        if (bp === null) return 1;
        return ap < bp ? -1 : 1;
      });
      const walked = ordered.filter((r) => {
        if (args?.p_nulls_done === undefined) return true;
        if (!nullsDone) return r.last_seen_at == null && (afterId == null || String(r.id) > afterId);
        if (r.last_seen_at == null) return false;
        if (afterSeen == null) return true;
        if (r.last_seen_at > afterSeen) return true;
        return r.last_seen_at === afterSeen && (afterId == null || String(r.id) > afterId);
      });
      return { data: walked.slice(0, Number(args?.p_limit ?? walked.length)), error: null };
    },
    from: () => ({
      select: () => {
        const chain: any = {
          eq: () => chain,
          or: () => chain,
          is: () => chain,
          gt: () => chain,
          lt: () => chain,
          order: () => chain,
          limit: async () => ({ data: [], error: null }),
          range: async () => ({ data: [], error: null }),
        };
        return chain;
      },
      update: () => ({ in: async () => ({ error: null }) }),
      delete: () => ({ in: async () => ({ error: null }) }),
    }),
  };
  return { supabase, asked };
}

let logged: string[] = [];
const capture = () => {
  logged = [];
  const push = (...args: any[]) => { logged.push(args.map(String).join(" ")); };
  vi.spyOn(console, "log").mockImplementation(push);
  vi.spyOn(console, "warn").mockImplementation(push);
  vi.spyOn(console, "error").mockImplementation(push);
};

describe("the expiry read's response ceiling", () => {
  afterEach(() => vi.restoreAllMocks());

  it("does not call a response at the API cap the end of the set", async () => {
    capture();
    // Since 27 Dec the read pages: it asks for one API response at a time and walks until the run's own bound, so a
    // corpus larger than the bound fills it instead of stopping at the first response.
    const { supabase, asked } = fakeRpcClient(preservedRows(MAX_EXPIRY_ROWS_PER_RUN + 500));
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: false });

    // One API response per call, never the run's bound in p_limit: the 1,000 is the API's cap, and a limit raised for
    // one caller is a limit that is wrong for the next one.
    expect(asked[0].args.p_limit).toBe(API_MAX_ROWS_PER_RESPONSE);
    expect(result.expiryReadSource).toBe("function");
    // The walk filled the run's bound and the corpus is bigger, so the run is truncated and says so.
    expect(result.truncated).toBe(true);
    expect(result.truncationBound).toBe(MAX_EXPIRY_ROWS_PER_RUN);
    const text = logged.join("\n");
    expect(text).toContain("did NOT reach the end of the set");
    expect(text).not.toContain(", reached the end of the set");
    // The warning no longer blames the API: the run stopped at its own bound, having read every page it asked for.
    expect(text).toContain("this run covered one run's worth");
    expect(text).not.toContain("The API returns at most");
  });

  it("still reads a short response as the end of the set", async () => {
    capture();
    const { supabase } = fakeRpcClient(preservedRows(400));
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: false });

    expect(result.truncated).toBeUndefined();
    expect(logged.join("\n")).toContain(", reached the end of the set");
    expect(logged.join("\n")).not.toContain("did NOT reach the end of the set");
  });

  it("does not call a dry run's read a truncation, and pages past the first response to be sure", async () => {
    capture();
    // 1,000 rows is one API response, and since 27 Dec the read pages past it: it finds the end of this set instead of
    // stopping on a page size. That is the same claim the cell made before the cursor, reached the honest way.
    const { supabase, asked } = fakeRpcClient(preservedRows(API_MAX_ROWS_PER_RESPONSE));
    const result = await runJobCleanup(supabase, { dryRun: true, skipUnseenCheck: false });

    expect(result.truncated).toBeUndefined();
    expect(asked.filter((a) => a.name === "job_expiry_candidates").length).toBeGreaterThan(1);
    expect(logged.join("\n")).toContain(", reached the end of the set");
    expect(logged.join("\n")).not.toContain("did NOT reach the end of the set");
  });
});
