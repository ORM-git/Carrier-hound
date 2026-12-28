import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { cleanupExitCode, decideExpiry, runJobCleanup } from "../../../scripts/cleanup";
import {
  BOARD_SEEN_FLAG,
  BOARD_SEEN_WINDOW_DAYS,
  boardSeenCutoffIso,
  boardSeenFlagOn,
  boardSeenWithinWindow,
  freshSighting,
} from "../../../src/lib/ingestion/boardSeenWindow";

/**
 * The board-seen gate (24 Dec 2026).
 *
 * Two things are pinned here, and they are the two ways this change can hurt:
 *
 * 1. A cleanup whose candidate read is NOT the shielded one must expire nothing and fail loudly. The fallback query has
 *    no board-seen clause, and with the flag on its rows carry a frozen `last_seen_at` - so falling through to it would
 *    expire live jobs on a stamp the crawl stopped moving.
 * 2. The exemptions must read board liveness, not `last_seen_at`, because `last_seen_at` is the column the flag
 *    freezes. Each case has its mirror: the same row with the flag off must behave exactly as it did before, or the
 *    change has altered retention rather than protected it.
 */

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
const nowIso = new Date().toISOString();

afterEach(() => {
  delete process.env[BOARD_SEEN_FLAG];
});

type Failure = { code?: string; message: string } | null;

function fakeClient(opts: { expiryError?: Failure; rpcError?: Failure; rpcRows?: any[] } = {}) {
  const expired = [
    {
      id: "job-1",
      title: "Role 1",
      company: "Acme",
      source: "greenhouse",
      source_id: "greenhouse:acme",
      source_type: "ats",
      last_seen_at: daysAgo(90),
      posted_at: daysAgo(90),
      expires_at: null,
    },
  ];
  let served = false;
  const supabase: any = {
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        or: () => chain,
        is: () => chain,
        gt: () => chain,
        lt: () => chain,
        in: () => chain,
        gte: () => chain,
        order: () => chain,
        range: async () => {
          if (table === "job_board_seen") return { data: [], error: null };
          if (!served) {
            served = true;
            return opts.expiryError ? { data: null, error: opts.expiryError } : { data: expired, error: null };
          }
          return { data: [], error: null };
        },
        update: () => ({ in: async () => ({ error: null }) }),
        limit: async () => {
          if (table === "job_board_seen") return { data: [], error: null };
          if (!served) {
            served = true;
            return opts.expiryError ? { data: null, error: opts.expiryError } : { data: expired, error: null };
          }
          return { data: [], error: null };
        },
      };
      return chain;
    },
    update: () => ({ in: async () => ({ error: null }) }),
    delete: () => ({ in: async () => ({ error: null }) }),
  };
  if (opts.rpcError !== undefined || opts.rpcRows !== undefined) {
    supabase.rpc = async () =>
      opts.rpcError ? { data: null, error: opts.rpcError } : { data: opts.rpcRows ?? [], error: null };
  }
  return supabase;
}

describe("A: a cleanup that cannot apply the shield expires nothing", () => {
  it("flag on, no rpc: fails loudly instead of reading unshielded candidates", async () => {
    process.env[BOARD_SEEN_FLAG] = "true";
    const result = await runJobCleanup(fakeClient(), { dryRun: false, skipUnseenCheck: true });
    expect(result.markedExpired).toBe(0);
    expect(result.failures.map((f) => f.stage)).toContain("select-expired");
    expect(cleanupExitCode(result)).toBe(1);
  });

  it("flag on, function not applied (42P01): fails loudly rather than falling back to the old query", async () => {
    process.env[BOARD_SEEN_FLAG] = "true";
    const result = await runJobCleanup(fakeClient({ rpcError: { code: "42P01", message: "relation public.job_board_seen does not exist" } }), {
      dryRun: false,
      skipUnseenCheck: true,
    });
    expect(result.markedExpired).toBe(0);
    expect(result.failures.map((f) => f.stage)).toContain("select-expired");
    expect(cleanupExitCode(result)).toBe(1);
  });

  it("flag off, no rpc: the old path still runs, unchanged", async () => {
    const result = await runJobCleanup(fakeClient(), { dryRun: false, skipUnseenCheck: true });
    expect(result.failures).toEqual([]);
    // The read asked once: this fixture's first page is short, and a short page ends the set (26 Dec 2026).
    expect(result.expiryPagesRead, "a short first page is one read").toBe(1);
    expect(result.markedExpired).toBe(1);
    expect(cleanupExitCode(result)).toBe(0);
  });
});

const ctxBase = {
  nowIso,
  unseenCutoff: daysAgo(BOARD_SEEN_WINDOW_DAYS),
  postedCutoff: daysAgo(45),
  usablePostedFloor: daysAgo(365 * 5),
  skipUnseenCheck: false,
  unseenExpiryDays: BOARD_SEEN_WINDOW_DAYS,
  maxPostedDays: 45,
  isUsablePostedAt: () => true,
  readAcceptance: (() => "complete") as any,
};

describe("B: the exemptions read board liveness, and the mirror case still behaves as before", () => {
  const job = {
    id: "job-60d",
    source: "greenhouse",
    source_id: "greenhouse:acme",
    source_type: "ats",
    posted_at: daysAgo(60),
    last_seen_at: daysAgo(30), // frozen: the board is read daily, the stamp stopped moving
    expires_at: null as string | null,
  };
  const boardSeen = new Map([["greenhouse:acme", daysAgo(0)]]);

  it("rule 3: old posted_at + frozen stamp + fresh board row is NOT a candidate", () => {
    const d = decideExpiry(job, { ...ctxBase, boardSeen, boardSeenNow: nowIso });
    expect(d.expire).toBe(false);
    expect(d.preserved).toBe(true);
    expect(d.reason).toContain("board greenhouse:acme read inside");
  });

  it("rule 3 mirror: the same row with no board liveness still expires on the 45-day rule", () => {
    // skipUnseenCheck isolates rule 3: with the unseen rule on, a 30-day-old stamp is caught by rule 2 first, which is
    // the correct order and is what the case below pins.
    const d = decideExpiry(job, { ...ctxBase, skipUnseenCheck: true });
    expect(d.expire).toBe(true);
    expect(d.reason).toContain("45d max age");
  });

  it("rule 2 mirror: with no board liveness the unseen rule still catches a stale stamp first", () => {
    const d = decideExpiry(job, { ...ctxBase });
    expect(d.expire).toBe(true);
    expect(d.reason).toContain("7d unseen");
  });

  it("rule 2: a stale stamp with a complete read is not proof of absence when the board is fresh", () => {
    const d = decideExpiry(
      { ...job, posted_at: daysAgo(3), last_seen_at: daysAgo(30) },
      { ...ctxBase, boardSeen, boardSeenNow: nowIso }
    );
    expect(d.expire).toBe(false);
  });

  it("rule 1: a passed expires_at is preserved by a fresh board row", () => {
    const d = decideExpiry({ ...job, posted_at: daysAgo(5), expires_at: daysAgo(2) }, { ...ctxBase, boardSeen, boardSeenNow: nowIso });
    expect(d.expire).toBe(false);
    expect(d.preserved).toBe(true);
  });

  it("rule 1 mirror: with no board liveness the stamp still does the work it always did", () => {
    const d = decideExpiry(
      { ...job, posted_at: daysAgo(5), last_seen_at: daysAgo(1), expires_at: daysAgo(2) },
      { ...ctxBase }
    );
    expect(d.expire).toBe(false);
    expect(d.preserved).toBe(true);
  });

  it("a row with no board row and a stale stamp is still expired - the flag does not make rows immortal", () => {
    const d = decideExpiry(
      { ...job, posted_at: daysAgo(5), last_seen_at: daysAgo(30) },
      { ...ctxBase, boardSeen: new Map([["greenhouse:other", daysAgo(0)]]), boardSeenNow: nowIso }
    );
    expect(d.expire).toBe(true);
  });
});

describe("the predicate itself", () => {
  it("only a board row inside the window counts", () => {
    const index = new Map([
      ["fresh", daysAgo(1)],
      ["stale", daysAgo(BOARD_SEEN_WINDOW_DAYS + 1)],
    ]);
    expect(boardSeenWithinWindow("fresh", index, nowIso)).toBe(true);
    expect(boardSeenWithinWindow("stale", index, nowIso)).toBe(false);
    expect(boardSeenWithinWindow("absent", index, nowIso)).toBe(false);
    expect(boardSeenWithinWindow(null, index, nowIso)).toBe(false);
    expect(boardSeenWithinWindow("fresh", undefined, nowIso)).toBe(false);
  });

  it("freshSighting falls back to the stamp when there is no board row", () => {
    const ctx = { unseenCutoff: daysAgo(BOARD_SEEN_WINDOW_DAYS), boardSeenNow: nowIso };
    expect(freshSighting({ source_id: "x", last_seen_at: daysAgo(1) }, ctx)).toBe(true);
    expect(freshSighting({ source_id: "x", last_seen_at: daysAgo(30) }, ctx)).toBe(false);
    expect(
      freshSighting({ source_id: "x", last_seen_at: daysAgo(30) }, { ...ctx, boardSeen: new Map([["x", daysAgo(0)]]) })
    ).toBe(true);
  });

  it("the cutoff is the window, not a second number", () => {
    expect(boardSeenCutoffIso(nowIso)).toBe(new Date(Date.parse(nowIso) - BOARD_SEEN_WINDOW_DAYS * 86400e3).toISOString());
  });

  it("the flag is read the way ingest.ts reads it, and the name is the one ingest.ts exports", () => {
    expect(boardSeenFlagOn("true")).toBe(true);
    expect(boardSeenFlagOn(" TRUE ")).toBe(true);
    expect(boardSeenFlagOn("false")).toBe(false);
    expect(boardSeenFlagOn("")).toBe(false);
    expect(boardSeenFlagOn(undefined)).toBe(false);
    // Drift guard: the env var name is a contract between two files, so assert it at its source rather than importing
    // the whole ingest module into a unit test.
    const ingestSource = fs.readFileSync(path.join(__dirname, "../../../scripts/ingest.ts"), "utf8");
    expect(ingestSource).toContain(`INGEST_BOARD_SEEN_FLAG = '${BOARD_SEEN_FLAG}'`);
    expect(ingestSource).toContain("=== 'true'");
  });
});
