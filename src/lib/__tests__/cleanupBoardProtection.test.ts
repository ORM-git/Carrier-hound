import { describe, expect, it } from "vitest";
import { decideExpiry } from "../../../scripts/cleanup";

/**
 * 18 Dec 2026: the open-board protection was `!skipUnseenCheck && last_seen_at >= unseenCutoff`, tying a
 * corpus-safety rule to the switch that disables the UNSEEN rule. A workflow_dispatch cleanup has no ingest shards,
 * so its own safety check sets skipUnseenCheck - and board protection went off with it. The dry run that day said
 * it would expire 322,286 rows past the 45-day rule, of which about 252,730 were jobs a board still listed.
 *
 * These cases are written from the dispatch shape, because that is the shape that was broken.
 */
const NOW = "2026-12-18T08:00:00.000Z";
const unseenCutoff = "2026-12-11T08:00:00.000Z"; // 7 days back
const postedCutoff = "2026-11-03T08:00:00.000Z"; // 45 days back
const usablePostedFloor = "2025-12-18T08:00:00.000Z";

const ctx = (skipUnseenCheck: boolean) => ({
  nowIso: NOW,
  unseenCutoff,
  postedCutoff,
  usablePostedFloor,
  skipUnseenCheck,
  unseenExpiryDays: 7,
  maxPostedDays: 45,
  isUsablePostedAt: (postedAt: string, floor: string) => postedAt >= floor,
});

// An ATS job posted 60 days ago that the employer's board listed two days ago.
const liveBoardJob = {
  id: "board-1",
  source: "greenhouse",
  source_type: "ats",
  expires_at: null,
  posted_at: "2026-10-19T08:00:00.000Z",
  last_seen_at: "2026-12-16T08:00:00.000Z",
};

describe("open-board protection survives a dispatch-shaped run", () => {
  it("preserves a board job when skipUnseenCheck is TRUE, which is the dispatch shape", () => {
    const decision = decideExpiry(liveBoardJob, ctx(true));
    expect(decision.expire, "a job a board still lists must never be expired").toBe(false);
    expect(decision.preserved).toBe(true);
    expect(decision.reason).toContain("Active open board job");
  });

  it("preserves the same job when skipUnseenCheck is FALSE, as it always did", () => {
    const decision = decideExpiry(liveBoardJob, ctx(false));
    expect(decision.expire).toBe(false);
    expect(decision.preserved).toBe(true);
  });

  it("still expires an ATS job whose board has NOT listed it inside the window", () => {
    const stale = { ...liveBoardJob, last_seen_at: "2026-11-01T08:00:00.000Z" };
    const decision = decideExpiry(stale, ctx(true));
    expect(decision.expire, "an ATS job the board stopped listing is dead").toBe(true);
    expect(decision.reason).toContain("45d max age");
  });

  it("still expires a non-ATS job past 45 days, board seen or not", () => {
    const nonAts = { ...liveBoardJob, source: "rss", source_type: "rss" };
    const decision = decideExpiry(nonAts, ctx(true));
    expect(decision.expire).toBe(true);
  });

  it("preserves a live board job whose expires_at has passed, because a date is not proof of death", () => {
    // 18 Dec 2026: 4,490 of the 4,535 active rows past expires_at had been seen on their board inside seven days,
    // and five of five sampled were postings the board still listed. This rule used to expire them.
    // Posted recently, so the 45-day rule cannot fire: this isolates the expires_at branch.
    const expiredButListed = { ...liveBoardJob, posted_at: "2026-12-15T08:00:00.000Z", expires_at: "2026-12-01T00:00:00.000Z" };
    const decision = decideExpiry(expiredButListed, ctx(true));
    expect(decision.expire).toBe(false);
    expect(decision.preserved).toBe(true);
    expect(decision.reason).toContain("expires_at");
  });

  it("still expires on expires_at once the board has stopped listing the job", () => {
    // The exemption delays the expiry, it does not prevent it: last_seen_at stops moving for a posting the board
    // dropped, so it becomes eligible again after the window. Without this the exemption would be immortality.
    const goneFromBoard = { ...liveBoardJob, expires_at: "2026-12-01T00:00:00.000Z", last_seen_at: "2026-11-20T08:00:00.000Z" };
    const decision = decideExpiry(goneFromBoard, { ...ctx(true), readAcceptance: () => "complete" as any });
    expect(decision.expire).toBe(true);
    expect(decision.reason).toContain("expires_at");
  });

  it("still expires a non-ATS row on expires_at, board seen or not", () => {
    const nonAts = { ...liveBoardJob, source: "rss", source_type: "rss", expires_at: "2026-12-01T00:00:00.000Z" };
    const decision = decideExpiry(nonAts, { ...ctx(true), readAcceptance: () => "complete" as any });
    expect(decision.expire).toBe(true);
    expect(decision.reason).toContain("expires_at");
  });

  it("does not expire a row that matches no rule", () => {
    const recent = { ...liveBoardJob, posted_at: "2026-12-15T08:00:00.000Z" };
    const decision = decideExpiry(recent, ctx(true));
    expect(decision.expire).toBe(false);
    expect(decision.preserved).toBe(false);
  });
});

/**
 * 21 Dec 2026: #3007 put the read-acceptance guard in front of the unseen rule. The classifier has its own cells, but
 * the JOIN - decideExpiry with a verdict that says the board was not read - had none, and a join with no cell is the
 * place a guard silently stops being consulted. The census behind this: 883 sources with no successful write in seven
 * days and 1,223 never reached at all, so a partial read mis-read as "no jobs" would start deleting rows from exactly
 * the boards that are already fragile.
 */
describe("a source read that is not complete never reaches the unseen rule", () => {
  // Seen 20 days ago: past the 7-day cutoff, so the unseen rule is the one that would take it.
  const stale = {
    id: "stale-1",
    source: "greenhouse",
    source_type: "ats",
    expires_at: null,
    posted_at: "2026-12-19T08:00:00.000Z",
    last_seen_at: "2026-11-28T08:00:00.000Z",
  };

  const withRead = (verdict: string) => ({
    ...ctx(false),
    readAcceptance: () => verdict as any,
  });

  it("preserves the row when the board read timed out, and says why", () => {
    const decision = decideExpiry(stale, withRead("timed-out"));
    expect(decision.expire).toBe(false);
    expect(decision.preserved).toBe(true);
    expect(decision.reason).toContain("source read not accepted");
    expect(decision.reason).toContain("timed-out");
  });

  it("preserves it for a partial or gapped read too - every verdict but complete", () => {
    for (const verdict of ["partial", "gapped", "capped", "failed", "throttled", "unproven"]) {
      const decision = decideExpiry(stale, withRead(verdict));
      expect(decision.expire, `verdict ${verdict} must not expire`).toBe(false);
      expect(decision.reason, `verdict ${verdict} must name the read`).toContain("source read not accepted");
    }
  });

  it("still expires the row when the read WAS complete, so the guard narrows the rule rather than disabling it", () => {
    const decision = decideExpiry(stale, withRead("complete"));
    expect(decision.expire).toBe(true);
    expect(decision.reason).toContain("unseen");
  });

  it("keeps the rule's old reach for a row no read can speak about", () => {
    // An unattributed row (no board identity) is the one case the guard leaves alone on purpose: no read is evidence
    // about it, so it keeps the behaviour it had before the guard existed.
    const decision = decideExpiry(stale, withRead("unattributed"));
    expect(decision.expire).toBe(true);
  });
});

/**
 * 23 Dec 2026: `expires_at` is written as "last fetch + 7 days" (src/lib/ingest/jobExpiry.ts:24), so on a board the
 * crawl revisits every three weeks the date passes while the board still lists the job. decideExpiry read it as proof of
 * death and the read-acceptance guard governed only the unseen rule, so cleanup's daily cron could expire live rows on a
 * date alone. These cells pin the gate: a date expires a row only when the pass holds a read strong enough to act on.
 */
describe("expires_at alone never expires a row (23 Dec)", () => {
  // Posted recently so the 45-day rule cannot fire, and unseen past the window so the board exemption cannot either:
  // the expires_at branch is the only one that can reach this row.
  const expired = {
    ...liveBoardJob,
    expires_at: "2026-12-01T00:00:00.000Z",
    posted_at: "2026-12-15T08:00:00.000Z",
    last_seen_at: "2026-11-20T08:00:00.000Z",
  };
  const withRead = (verdict: string) => ({ ...ctx(false), readAcceptance: () => verdict as any });

  it("expires it when the source has a proven complete recent read", () => {
    const decision = decideExpiry(expired, withRead("complete"));
    expect(decision.expire).toBe(true);
    expect(decision.reason).toContain("expires_at");
  });

  it("does not expire it when the source has no proven read, even though expires_at has passed", () => {
    for (const verdict of ["unread", "interrupted", "unproven", "timed-out", "capped"]) {
      const decision = decideExpiry(expired, withRead(verdict));
      expect(decision.expire, `verdict ${verdict} must not expire on a date`).toBe(false);
      expect(decision.preserved, `verdict ${verdict} must be reported as preserved`).toBe(true);
      expect(decision.reason).toContain("not accepted");
    }
  });

  it("expires nothing when the proof read itself failed, on either shape of the run", () => {
    for (const skip of [false, true]) {
      const decision = decideExpiry(expired, ctx(skip));
      expect(decision.expire, `skipUnseenCheck=${skip} must not expire without a proof`).toBe(false);
      expect(decision.preserved).toBe(true);
      expect(decision.reason).toContain("not accepted");
    }
  });
});
