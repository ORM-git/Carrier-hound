import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const DAY = 24 * 60 * 60 * 1000;
/** The usable posted_at window the fix pins. A posted date older than this is not a date. */
const FLOOR_DAYS = 1825;

/** A posted_at N days before now, in the ISO shape the adapter writes. */
const postedDaysAgo = (days: number, now: number) => new Date(now - days * DAY).toISOString();

/** A row that the board is still listing: seen yesterday, so the unseen rule cannot touch it. */
const seenYesterday = (now: number) => new Date(now - DAY).toISOString();

async function loadCleanup() {
  vi.resetModules();
  // Non-literal path, the same reason the company-resolution test uses one: run the real cleanup
  // module without pulling scripts/** into the app type-check.
  const cleanupPath = "../../../scripts/cleanup";
  return (await import(/* @vite-ignore */ cleanupPath)) as any;
}

/**
 * A stand-in for the Supabase client with just the chain cleanup builds: select/eq/or/lt/limit for
 * both reads, and update/delete/in for the writes. It records every or() filter it is given, so a
 * test can read what the query asked for rather than only what came back.
 */
/**
 * The function cleanup calls when the client has an rpc: public.job_expiry_candidates, with the shape it returns - the
 * candidate rows. The predicate is the function's own, from
 * docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql; this is a fake's reading of it, and it has
 * to move when that does.
 */
function expiryCandidates(rows: Row[], args: any) {
  const nowIso = String(args?.p_now ?? "");
  const unseen = String(args?.p_unseen_cutoff ?? "");
  const postedCutoff = String(args?.p_posted_cutoff ?? "");
  const floor = String(args?.p_usable_floor ?? "");
  const skipUnseen = Boolean(args?.p_skip_unseen);
  const matched = rows.filter((r) => {
    if (r.is_active === false) return false;
    if (r.expires_at && r.expires_at < nowIso) return true;
    if (!skipUnseen && r.last_seen_at && r.last_seen_at < unseen) return true;
    if (r.posted_at && r.posted_at < postedCutoff && r.posted_at >= floor) return true;
    return false;
  });
  matched.sort((a, b) => {
    const ap = a.posted_at ?? "~"; // nulls last, as the function orders them
    const bp = b.posted_at ?? "~";
    if (ap !== bp) return ap < bp ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  // The cursor, as the function applies it since 27 Dec: the null block by id, then the dated rows on
  // (last_seen_at, id). A call with no cursor arguments is the old six-argument call and reads the head.
  const nullsDone = args?.p_nulls_done === true;
  const afterId = args?.p_after_id ?? null;
  const afterSeen = args?.p_after_last_seen_at ?? null;
  const walked = matched.filter((r) => {
    if (args?.p_nulls_done === undefined) return true;
    if (!nullsDone) return r.last_seen_at == null && (afterId == null || r.id > afterId);
    if (r.last_seen_at == null) return false;
    if (afterSeen == null) return true;
    if (r.last_seen_at > afterSeen) return true;
    return r.last_seen_at === afterSeen && (afterId == null || r.id > afterId);
  });
  const page = walked.slice(0, Number(args?.p_limit ?? walked.length));
  return { data: page, error: null };
}

function fakeDb(pages: Row[][], opts: { rpcRows?: Row[] } = {}) {
  const filters: string[] = [];
  let reads = 0;
  const q: any = {
    select: () => q,
    eq: () => q,
    or: (filter: string) => {
      filters.push(filter);
      return q;
    },
    lt: () => q,
    // The expiry read orders by (posted_at, id) and continues from a cursor, so the fake carries those steps as
    // well as the page limit; a chain that stops at .or() is not the chain cleanup builds.
    order: () => q,
    is: () => q,
    gt: () => q,
    limit: async () => ({ data: pages[reads++] ?? [], error: null }),
    range: async () => ({ data: pages[reads++] ?? [], error: null }),
    update: () => q,
    in: async () => ({ error: null }),
    delete: () => q,
  };
  const client: any = { from: () => q };
  if (opts.rpcRows) {
    client.rpc = async (name: string, args: any) =>
      name === "job_expiry_candidates" ? expiryCandidates(opts.rpcRows!, args) : { data: null, error: null };
  }
  return { client, filters };
}

describe("the 45-day max-age rule and an absurd posted_at", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("treats a posted_at older than the usable window as no date at all", async () => {
    const { isUsablePostedAt, MAX_USABLE_POSTED_DAYS } = await loadCleanup();
    const now = Date.now();
    const floor = new Date(now - FLOOR_DAYS * DAY).toISOString();
    expect(MAX_USABLE_POSTED_DAYS).toBe(FLOOR_DAYS);

    // The row that started this: posted 3,558 days ago, still being heartbeated.
    expect(isUsablePostedAt(postedDaysAgo(3558, now), floor)).toBe(false);
    // A real posting date inside the window is still a date.
    expect(isUsablePostedAt(postedDaysAgo(45, now), floor)).toBe(true);
    expect(isUsablePostedAt(postedDaysAgo(400, now), floor)).toBe(true);
    // Nothing is not a date, and neither is an adapter's zero value.
    expect(isUsablePostedAt(null, floor)).toBe(false);
    expect(isUsablePostedAt(undefined, floor)).toBe(false);
    expect(isUsablePostedAt("0001-01-01 00:00:00+00", floor)).toBe(false);
  });

  it("never lets an absurd posted_at make a live board job immortal, and never expires on one", async () => {
    const { runJobCleanup } = await loadCleanup();
    const now = Date.now();
    const seen = seenYesterday(now);

    const rows: Row[] = [
      // The class this fixes: a live board job whose posted_at is an adapter artefact. Today it is
      // selected by the max-age rule on every run and preserved by the board exemption on every run,
      // so it is never expired and never leaves the window.
      {
        id: "absurd-ats",
        title: "Account Executive",
        company: "Pillar Technology",
        source: "lever",
        source_type: "ats",
        posted_at: postedDaysAgo(3558, now),
        last_seen_at: seen,
        expires_at: null,
      },
      // A direct source with the same artefact. Today the max-age rule expires it on the strength of
      // a date that is not a date.
      {
        id: "absurd-direct",
        title: "Engineer",
        company: "Somewhere",
        source: "wpjobs",
        source_type: "direct",
        posted_at: postedDaysAgo(3558, now),
        last_seen_at: seen,
        expires_at: null,
      },
      // Unchanged behaviour either side of the fix: a 60-day-old date inside the usable window.
      {
        id: "old-ats",
        title: "Nurse",
        company: "Hospital",
        source: "greenhouse",
        source_type: "ats",
        posted_at: postedDaysAgo(60, now),
        last_seen_at: seen,
        expires_at: null,
      },
      {
        id: "old-direct",
        title: "Clerk",
        company: "County",
        source: "wpjobs",
        source_type: "direct",
        posted_at: postedDaysAgo(60, now),
        last_seen_at: seen,
        expires_at: null,
      },
    ];

    const { client, filters } = fakeDb([rows, []]);
    const result = await runJobCleanup(client, {});

    // Only the 60-day-old live board job is preserved; the absurd date is not a reason to preserve.
    expect(result.preservedBoardJobs).toBe(1);
    // Only the 60-day-old direct row expires; the absurd date is not a reason to expire either.
    expect(result.markedExpired).toBe(1);

    // And the read must not ask for a posted_at it cannot use: the floor is part of the filter.
    const floor = new Date(now - FLOOR_DAYS * DAY).toISOString().slice(0, 10);
    expect(filters[0]).toContain("posted_at.gte.");
    expect(filters[0]).toContain(floor);
  });

  it("reaches the same two decisions through job_expiry_candidates", async () => {
    const { runJobCleanup } = await loadCleanup();
    const now = Date.now();
    const seen = seenYesterday(now);

    // The same four rows as the cell above, read through the function instead of the query. The floor is the
    // function's parameter rather than a filter string, so the thing this pins is the outcome: the absurd date
    // preserves nothing and expires nothing, the 60-day date does exactly what it did before.
    const rows: Row[] = [
      { id: "absurd-ats", title: "Account Executive", company: "Pillar Technology", source: "lever", source_type: "ats",
        posted_at: postedDaysAgo(3558, now), last_seen_at: seen, expires_at: null, is_active: true },
      { id: "absurd-direct", title: "Engineer", company: "Somewhere", source: "wpjobs", source_type: "direct",
        posted_at: postedDaysAgo(3558, now), last_seen_at: seen, expires_at: null, is_active: true },
      { id: "old-ats", title: "Nurse", company: "Hospital", source: "greenhouse", source_type: "ats",
        posted_at: postedDaysAgo(60, now), last_seen_at: seen, expires_at: null, is_active: true },
      { id: "old-direct", title: "Clerk", company: "County", source: "wpjobs", source_type: "direct",
        posted_at: postedDaysAgo(60, now), last_seen_at: seen, expires_at: null, is_active: true },
    ];

    const { client } = fakeDb([rows, []], { rpcRows: rows });
    const result = await runJobCleanup(client, {});

    expect(result.expiryReadSource).toBe("function");
    expect(result.preservedBoardJobs).toBe(1);
    expect(result.markedExpired).toBe(1);
  });
});
