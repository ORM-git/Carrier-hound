import { describe, expect, it } from "vitest";
import { decideExpiry } from "../../../../scripts/cleanup";
import {
  INTERRUPTED_REASONS,
  buildReadAcceptance,
  classifyRead,
  lastReadsByBoard,
  sourceIdToBoardKey,
  unseenExpiryAllowed,
  verdictForRead,
  type BoardRead,
} from "../readAcceptance";
import { FAILED_READ_REASONS } from "../fetchEvidence";

/**
 * The acceptance guard (21 Dec 2026, owner-approved precondition on the per-source time budget).
 *
 * The unseen rule expires a job because it is ABSENT from a read. That inference is only sound when the read was
 * complete: a fetch that timed out, lost a page, was throttled, was capped, or never ran proves nothing about the
 * board. The budget makes thin reads routine, so the guard has to be in place before anything writes them.
 *
 * The cell that matters is "a timed-out board's row never reaches the unseen expiry path". It is written against
 * decideExpiry, the real decision, and it reds if the guard is removed: with `readAcceptance` dropped from the
 * context the same row expires on `last_seen_at`.
 */
const NOW = "2026-12-21T08:00:00.000Z";
const unseenCutoff = "2026-12-14T08:00:00.000Z"; // 7 days back
const postedCutoff = "2026-11-06T08:00:00.000Z"; // 45 days back
const usablePostedFloor = "2025-12-21T08:00:00.000Z";

const ctx = (readAcceptance?: ReturnType<typeof buildReadAcceptance>) => ({
  nowIso: NOW,
  unseenCutoff,
  postedCutoff,
  usablePostedFloor,
  skipUnseenCheck: false,
  unseenExpiryDays: 7,
  maxPostedDays: 45,
  isUsablePostedAt: (postedAt: string, floor: string) => postedAt >= floor,
  readAcceptance,
});

const read = (over: Partial<BoardRead> = {}): BoardRead => ({
  source: "greenhouse",
  board: "spacex",
  complete: true,
  completenessReason: "all_pages_ok_total_matches",
  finishedAt: "2026-12-20T08:00:00.000Z",
  ...over,
});

/** An ATS row the board has not listed since 1 Dec: 20 days unseen, inside the 45-day age rule. */
const unseenJob = {
  id: "job-1",
  source: "greenhouse",
  source_id: "greenhouse:spacex",
  source_type: "ats",
  expires_at: null,
  posted_at: "2026-12-05T08:00:00.000Z",
  last_seen_at: "2026-12-01T08:00:00.000Z",
};

describe("classifyRead: which reads are strong enough to expire a job on", () => {
  it("treats a timed-out, failed, throttled, gapped, capped or absent read as interrupted", () => {
    for (const reason of ["page_timeout", "page_error", "page_rate_limited", "page_gap", "capped", "no_pages"]) {
      expect(classifyRead(false, reason), reason).toBe("interrupted");
      expect(unseenExpiryAllowed(classifyRead(false, reason)), reason).toBe(false);
    }
  });

  it("treats a finished read that cannot prove it saw the whole board as unproven, not as a miss", () => {
    for (const reason of ["total_unknown", "total_mismatch", "empty_without_reported_total", "something_new"]) {
      expect(classifyRead(false, reason), reason).toBe("unproven");
      expect(unseenExpiryAllowed(classifyRead(false, reason)), reason).toBe(false);
    }
  });

  it("accepts only a complete read", () => {
    expect(classifyRead(true, "all_pages_ok_total_matches")).toBe("complete");
    expect(classifyRead(true, "single_response_source")).toBe("complete");
    expect(unseenExpiryAllowed("complete")).toBe(true);
  });

  it("a row with no board identity is unattributed: no read speaks about it, so the rule keeps its old reach", () => {
    expect(unseenExpiryAllowed("unattributed")).toBe(true);
  });

  it("has no read at all means unread, which also does not authorize an expiry", () => {
    expect(verdictForRead(undefined)).toBe("unread");
    expect(unseenExpiryAllowed("unread")).toBe(false);
  });
});

describe("board keys: one board, two spellings", () => {
  it("reads a colon source_id and a dash source_id as the same board", () => {
    expect(sourceIdToBoardKey("greenhouse:spacex")).toBe("greenhouse:spacex");
    expect(sourceIdToBoardKey("greenhouse-spacex")).toBe("greenhouse:spacex");
  });

  it("keeps a source id with its own colons intact, and refuses an empty id", () => {
    expect(sourceIdToBoardKey("oracle:eofd.fa.us6.oraclecloud.com:cx_1001")).toBe(
      "oracle:eofd.fa.us6.oraclecloud.com:cx_1001"
    );
    expect(sourceIdToBoardKey(null)).toBeNull();
    expect(sourceIdToBoardKey("  ")).toBeNull();
  });
});

describe("lastReadsByBoard: the newest read is the one that speaks", () => {
  it("keeps the newest row per board, across both key spellings", () => {
    const map = lastReadsByBoard([
      read({ complete: true, finishedAt: "2026-12-15T08:00:00.000Z" }),
      read({ complete: false, completenessReason: "page_timeout", finishedAt: "2026-12-20T08:00:00.000Z" }),
    ]);
    expect(map.size).toBe(1);
    expect(verdictForRead(map.get("greenhouse:spacex"))).toBe("interrupted");
  });

  it("keeps a row whose timestamp will not parse rather than dropping the only evidence of a read", () => {
    const map = lastReadsByBoard([read({ finishedAt: "not a date" })]);
    expect(verdictForRead(map.get("greenhouse:spacex"))).toBe("complete");
  });
});

describe("a timed-out source read is never a missing-job signal", () => {
  it("does not expire a row whose board's last read timed out", () => {
    const acceptance = buildReadAcceptance([
      read({ complete: false, completenessReason: "page_timeout", finishedAt: "2026-12-20T08:00:00.000Z" }),
    ]);
    const decision = decideExpiry(unseenJob, ctx(acceptance));
    expect(decision.expire, "a timed-out read must not expire the board's jobs").toBe(false);
    expect(decision.preserved).toBe(true);
    expect(decision.reason).toContain("source read not accepted (interrupted)");
  });

  it("does not expire a row whose board was never read inside the window", () => {
    const acceptance = buildReadAcceptance([]);
    const decision = decideExpiry(unseenJob, ctx(acceptance));
    expect(decision.expire).toBe(false);
    expect(decision.reason).toContain("source read not accepted (unread)");
  });

  it("does not expire a row whose board's read finished but could not prove it saw the whole board", () => {
    const acceptance = buildReadAcceptance([
      read({ complete: false, completenessReason: "total_unknown" }),
    ]);
    const decision = decideExpiry(unseenJob, ctx(acceptance));
    expect(decision.expire).toBe(false);
    expect(decision.reason).toContain("source read not accepted (unproven)");
  });

  it("still expires the same row when the board's read was complete", () => {
    const acceptance = buildReadAcceptance([read({ complete: true })]);
    const decision = decideExpiry(unseenJob, ctx(acceptance));
    expect(decision.expire, "a complete read that misses the job is a miss").toBe(true);
    expect(decision.reason).toContain("7d unseen");
  });

  it("no read-acceptance at all shields the row: absent evidence is not permission (23 Dec)", () => {
    // This is the mutation pin, and its direction flipped on 23 Dec. Until then an absent index meant "treat the read
    // as complete", so a pass holding no evidence expired the row - the default that let cleanup expire live rows on a
    // date. Absent evidence now shields, so the cell above can only pass because a verdict was consulted, not because
    // the guard was missing.
    const unguarded = decideExpiry(unseenJob, ctx(undefined));
    expect(unguarded.expire).toBe(false);
    expect(unguarded.preserved).toBe(true);
    expect(unguarded.reason).toContain("not accepted");
  });

  it("shields the unseen rule only: a row past the posted_at maximum still drains", () => {
    const old = { ...unseenJob, posted_at: "2026-09-01T08:00:00.000Z", source_type: "rss", source: "rss" };
    const acceptance = buildReadAcceptance([
      read({ complete: false, completenessReason: "page_timeout" }),
    ]);
    const decision = decideExpiry(old, ctx(acceptance));
    expect(decision.expire, "the age rule judges a date, not an absence").toBe(true);
    expect(decision.reason).toContain("45d max age");
  });

  it("a board with no jobs in the candidate set costs nothing: the index answers unread", () => {
    const acceptance = buildReadAcceptance([read({ board: "other-board" })]);
    expect(acceptance({ source_id: "greenhouse:spacex" })).toBe("unread");
    expect(acceptance({ source_id: "greenhouse:other-board" })).toBe("complete");
    expect(acceptance({ source_id: null })).toBe("unattributed");
  });
});

describe("loading the evidence is paged, because the table holds one row per fetch", () => {
  /**
   * PostgREST caps a select at the server's page size. A one-shot read of a busy family's week returns the first
   * page and nothing else, and every board past it reads as unread and is shielded - a cleanup that quietly stops
   * expiring is the failure this whole guard must not introduce.
   */
  function fakeEvidence(rows: Record<string, unknown>[], opts: { fail?: boolean } = {}) {
    const calls: { from: number; to: number; n: number }[] = [];
    let span = { from: 0, to: 0 };
    const builder: any = {
      select: () => builder,
      gte: () => builder,
      in: () => builder,
      order: () => builder,
      range: (from: number, to: number) => {
        span = { from, to };
        return builder;
      },
      then: (resolve: any) => {
        if (opts.fail) return Promise.resolve({ data: null, error: { message: "relation does not exist" } }).then(resolve);
        const slice = rows.slice(span.from, span.to + 1);
        calls.push({ ...span, n: slice.length });
        return Promise.resolve({ data: slice, error: null }).then(resolve);
      },
    };
    return { client: { from: () => builder } as any, calls };
  }

  it("reads every page, and the newest read for a board is the one that counts", async () => {
    const { loadBoardReads } = (await import("../../../../scripts/cleanup")) as any;
    const rows = Array.from({ length: 1500 }, (_, i) => ({
      source: "greenhouse",
      board: `board-${i}`,
      complete: true,
      completeness_reason: "all_pages_ok_total_matches",
      finished_at: "2026-12-20T08:00:00.000Z",
    }));
    rows.push({
      source: "greenhouse",
      board: "board-0",
      complete: false,
      completeness_reason: "page_timeout",
      finished_at: "2026-12-21T07:00:00.000Z",
    });
    const { client, calls } = fakeEvidence(rows);
    const reads = await loadBoardReads(client, [{ source_id: "greenhouse:board-0" }], "2026-12-14T08:00:00.000Z");
    expect(reads).toHaveLength(1501);
    expect(calls.length, "a 1,501-row answer is two pages, not one").toBe(2);
    expect(buildReadAcceptance(reads)({ source_id: "greenhouse:board-0" })).toBe("interrupted");
  });

  it("returns null when the evidence cannot be read, so the caller can say so instead of shielding everything", async () => {
    const { loadBoardReads } = (await import("../../../../scripts/cleanup")) as any;
    const { client } = fakeEvidence([], { fail: true });
    expect(await loadBoardReads(client, [{ source_id: "greenhouse:board-0" }], "2026-12-14T08:00:00.000Z")).toBeNull();
  });

  it("asks for nothing when no candidate row carries a board identity", async () => {
    const { loadBoardReads } = (await import("../../../../scripts/cleanup")) as any;
    const { client, calls } = fakeEvidence([]);
    expect(await loadBoardReads(client, [{ source_id: null }], "2026-12-14T08:00:00.000Z")).toEqual([]);
    expect(calls.length).toBe(0);
  });
});

describe("reason vocabulary", () => {
  it("every reason the source-health gate counts as a failure is an interrupted read", () => {
    // The gate (scripts/check-source-health.ts) and the evaluator share one vocabulary but ask different
    // questions: the gate asks "is this board failing", the evaluator asks "may this read justify an
    // expiry". Every reason the gate treats as a failure must also stop the evaluator trusting the read,
    // or a board can be failing for the gate while its rows expire unproven.
    // Subset, not equality: `capped` and `page_timeout` interrupt a read without being a hard failure here.
    for (const reason of FAILED_READ_REASONS) {
      expect(INTERRUPTED_REASONS.has(reason)).toBe(true);
    }
  });
});
