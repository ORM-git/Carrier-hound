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
    const decision = decideExpiry(goneFromBoard, ctx(true));
    expect(decision.expire).toBe(true);
    expect(decision.reason).toContain("expires_at");
  });

  it("still expires a non-ATS row on expires_at, board seen or not", () => {
    const nonAts = { ...liveBoardJob, source: "rss", source_type: "rss", expires_at: "2026-12-01T00:00:00.000Z" };
    const decision = decideExpiry(nonAts, ctx(true));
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
