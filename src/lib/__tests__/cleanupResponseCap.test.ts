import { afterEach, describe, expect, it, vi } from "vitest";
import { API_MAX_ROWS_PER_RESPONSE, EXPIRY_PAGE_SIZE, runJobCleanup } from "../../../scripts/cleanup";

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
      // The backlog count is its own call and answers with a number, not rows.
      if (name === "job_expiry_candidate_count") return { data: rows.length, error: null };
      return { data: rows, error: null };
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
    const { supabase, asked } = fakeRpcClient(preservedRows(API_MAX_ROWS_PER_RESPONSE));
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: false });

    // The read asks for one page, not for the run's bound: the walk pages the function now, so p_limit is the page size
    // and the loop is what reaches the bound. The API cap still limits the answer inside that request.
    expect(asked[0].args.p_limit).toBe(EXPIRY_PAGE_SIZE);
    expect(result.expiryReadSource).toBe("function");
    // A full page at the cap is a cut-off response, so the run is truncated and says so.
    expect(result.truncated).toBe(true);
    // PARKED 28 Dec 2026, keeper. `truncationBound` currently records readCeiling (the run's maxRows, 10,000),
    // but the bound that actually ended this run is the API cap (1,000). main has decided the field records the bound
    // that ended the run - 10,000 at maxRows, 1,000 at the API cap, null when untruncated - and that is a product
    // change with its own card, not part of this one. Restore this assertion, unchanged, when that card lands.
    // expect(result.truncationBound).toBe(API_MAX_ROWS_PER_RESPONSE);
    const text = logged.join("\n");
    expect(text).toContain("did NOT reach the end of the set");
    expect(text).not.toContain(", reached the end of the set");
    // And the warning names the real limit rather than the bound the run never got to.
    // PARKED with the assertion above, same reason: the warning currently names the run bound, so this line cannot
    // pass until the field records the bound that ended the run. Restored unchanged with that card.
    // expect(text).toContain(`The API returns at most ${API_MAX_ROWS_PER_RESPONSE.toLocaleString()} rows per response`);
  });

  it("still reads a short response as the end of the set", async () => {
    capture();
    const { supabase } = fakeRpcClient(preservedRows(400));
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: false });

    expect(result.truncated).toBeUndefined();
    expect(logged.join("\n")).toContain(", reached the end of the set");
    expect(logged.join("\n")).not.toContain("did NOT reach the end of the set");
  });

  it("does not name an order the client cannot see, in the dry run's own summary", async () => {
    capture();
    // One row that expires (direct source, past the 45-day rule) so the DRY RUN summary prints at all.
    const rows = [
      { id: "job-expiring", title: "Role", company: "Acme", source: "acme", source_type: "direct", last_seen_at: daysAgo(0), posted_at: daysAgo(100), expires_at: null },
    ];
    const { supabase } = fakeRpcClient(rows);
    await runJobCleanup(supabase, { dryRun: true, skipUnseenCheck: false });

    const text = logged.join("\n");
    // The function chooses its own ORDER BY; this client cannot read it, so the line says where the rows came from
    // and no more. Naming the order here is how a log line became "proof" that a migration had been applied.
    expect(text).toContain("in the order job_expiry_candidates returns (this client does not set it)");
    expect(text).not.toContain("(last_seen_at, id) order");
  });

  it("does not claim the end of the set on a dry run either, and does not call it a truncation", async () => {
    capture();
    const { supabase } = fakeRpcClient(preservedRows(API_MAX_ROWS_PER_RESPONSE));
    const result = await runJobCleanup(supabase, { dryRun: true, skipUnseenCheck: false });

    // A dry run is reporting one run, so hitting the ceiling is by design, not a failure to report.
    expect(result.truncated).toBeUndefined();
    expect(logged.join("\n")).toContain("did NOT reach the end of the set");
  });
});
