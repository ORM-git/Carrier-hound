import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildReadAcceptance } from "../../lib/ingestion/readAcceptance";
import { decideExpiry, purgeIdsToDelete } from "../../../scripts/cleanup";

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

  it("preserves a non-ATS row past expires_at when its board listed it inside the window", () => {
    // 27 Dec 2026: the freshness branch used to require an ATS source, so a feed row past `expires_at` fell straight
    // to the expire below however recently its board listed it. 4,069 rows were due to close on 29-31 Dec for that
    // reason alone, every one non-ATS, and none of them missing a shield row. Posted recently, so the 45-day rule
    // cannot fire and this isolates the expires_at branch.
    const nonAts = {
      ...liveBoardJob,
      source: "rss",
      source_type: "rss",
      posted_at: "2026-12-15T08:00:00.000Z",
      expires_at: "2026-12-01T00:00:00.000Z",
    };
    const decision = decideExpiry(nonAts, { ...ctx(true), readAcceptance: () => "complete" as any });
    expect(decision.expire, "a row a board listed two days ago must not close on a date").toBe(false);
    expect(decision.preserved).toBe(true);
    expect(decision.reason).toContain("Active open board job");
  });

  it("still closes a non-ATS row past expires_at once its board has stopped listing it", () => {
    // The exemption delays the expiry, it does not prevent it - the same bound the ATS cell pins. Without this a
    // non-ATS row whose board was read once would never close.
    const nonAts = {
      ...liveBoardJob,
      source: "rss",
      source_type: "rss",
      posted_at: "2026-12-15T08:00:00.000Z",
      expires_at: "2026-12-01T00:00:00.000Z",
      last_seen_at: "2026-11-20T08:00:00.000Z",
    };
    const decision = decideExpiry(nonAts, { ...ctx(true), readAcceptance: () => "complete" as any });
    expect(decision.expire).toBe(true);
    expect(decision.reason).toContain("expires_at");
  });

  it("still expires a non-ATS row past the 45-day maximum, board seen or not", () => {
    // Rule 3 is unchanged by the 27 Dec widening: being seen does not extend the retention maximum on a feed source.
    const nonAts = { ...liveBoardJob, source: "rss", source_type: "rss", expires_at: "2026-12-01T00:00:00.000Z" };
    const decision = decideExpiry(nonAts, { ...ctx(true), readAcceptance: () => "complete" as any });
    expect(decision.expire).toBe(true);
    expect(decision.reason).toContain("45d max age");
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

/**
 * 23 Dec 2026: the purge deleted on a date. `last_seen_at` older than 14 days was the whole test, so a board the crawl
 * revisits every three weeks had rows deleted at 14 days that the board was still listing - and a purge has no undo.
 * The gate is the unseen rule's proof applied to the harsher decision.
 */
describe("the 14-day purge deletes only what a complete read missed (23 Dec)", () => {
  const purgedRow = { id: "purge-1", source: "greenhouse", source_id: "greenhouse:acme", last_seen_at: "2026-12-01T08:00:00.000Z" };
  const indexWith = (complete: boolean, completenessReason: string) =>
    buildReadAcceptance([
      { source: "greenhouse", board: "acme", complete, completenessReason, finishedAt: "2026-12-20T08:00:00.000Z" },
    ]);

  it("purges a row at 14 days when its board was read completely and did not list it", () => {
    const { ids, shielded } = purgeIdsToDelete([purgedRow], indexWith(true, "complete"));
    expect(ids, "a complete read that missed the row is proof it is gone").toEqual(["purge-1"]);
    expect(shielded).toBe(0);
  });

  it("does not purge a row at 14 days when the board's last read was incomplete", () => {
    for (const reason of ["page_timeout", "page_gap", "capped", "total_unknown"]) {
      const { ids, shielded } = purgeIdsToDelete([purgedRow], indexWith(false, reason));
      expect(ids, `an incomplete read (${reason}) proves nothing about the board, so nothing is deleted`).toEqual([]);
      expect(shielded).toBe(1);
    }
  });

  it("purges nothing when the proof read itself failed, and says so", () => {
    const rows = [purgedRow, { ...purgedRow, id: "purge-2" }, { ...purgedRow, id: "purge-3", source_id: "lever:other" }];
    const { ids, shielded, verdicts } = purgeIdsToDelete(rows, undefined);
    expect(ids, "no evidence at all must delete nothing, not everything").toEqual([]);
    expect(shielded).toBe(3);
    expect(verdicts.unread).toBe(3);
  });

  it("a board with no read inside the window is unread, so its rows are held back", () => {
    // The row's own board has no evidence row at all: the crawl did not visit it. That is the three-week cycle case,
    // and it is the one that was deleting live jobs.
    const complete = indexWith(true, "complete");
    expect(purgeIdsToDelete([purgedRow], complete).ids, "sanity: the index does answer for this board").toEqual(["purge-1"]);
    const noReadForThisBoard = buildReadAcceptance([
      { source: "greenhouse", board: "some-other-board", complete: true, completenessReason: "complete", finishedAt: "2026-12-20T08:00:00.000Z" },
    ]);
    const held = purgeIdsToDelete([purgedRow], noReadForThisBoard);
    expect(held.ids, "a board nobody read is not a board whose row is gone").toEqual([]);
    expect(held.shielded).toBe(1);
  });

  it("the delete path consumes the gate's ids, not the candidate list", () => {
    // Source read, not behaviour: the cells above prove the decision, this one pins that the delete loop uses it. A
    // revert of the wiring would leave every cell above green while the live run deleted the whole candidate page.
    const source = readFileSync(join(__dirname, "../../../scripts/cleanup.ts"), "utf8");
    expect(source).toContain("purgeIdsToDelete(purgeJobs, purgeIndex)");
    expect(source, "the purge select must carry source_id or every row is unattributed").toContain(
      "'id, title, company, source, source_id, last_seen_at, status'"
    );
    expect(source, "a failed proof read is a reported failure, not a silent no-op").toContain('stage: "purge-proof"');
  });
});

/**
 * 24 Dec 2026, from the design review: the 23 Dec gate returned early when the read was not accepted, so on a row past
 * `expires_at` the 45-day rule never ran. A shield on one rule became an exemption from all of them, and the row most
 * likely to need the age rule - on a board nobody can read - was the one that kept its 45-day maximum unjudged.
 */
describe("an unproven read is a shield, not an exemption from the age rules (24 Dec)", () => {
  const withRead = (verdict: string) => ({ ...ctx(false), readAcceptance: () => verdict as any });
  // Past expires_at, past 45 days, and not seen on its board inside the window: every date says old.
  const agedNonAts = {
    id: "aged-rss",
    source: "rss",
    source_type: "rss",
    expires_at: "2026-12-01T00:00:00.000Z",
    posted_at: "2026-10-01T08:00:00.000Z",
    last_seen_at: "2026-11-01T08:00:00.000Z",
  };
  const agedAts = { ...agedNonAts, id: "aged-ats", source: "greenhouse", source_type: "ats" };

  it("the two aged rows close on the 45-day rule, on either kind of source", () => {
    for (const row of [agedNonAts, agedAts]) {
      const decision = decideExpiry(row, withRead("page_timeout"));
      expect(decision.expire, `${row.id}: an unproven read must not stop the age rule`).toBe(true);
      expect(decision.reason).toContain("45d max age");
      expect(decision.preserved).toBe(false);
    }
  });

  it("a row the board still lists is preserved, whatever the read verdict was", () => {
    // Same aged dates, but the employer's board listed it two days ago: that is the open-board protection, and it
    // outranks the age rule it was written for.
    const listed = { ...agedAts, last_seen_at: "2026-12-16T08:00:00.000Z" };
    const decision = decideExpiry(listed, withRead("interrupted"));
    expect(decision.expire).toBe(false);
    expect(decision.preserved).toBe(true);
    expect(decision.reason).toContain("Active open board job");
  });

  it("no row expires solely from an unproven read", () => {
    // expires_at passed, posted recently, board read not accepted: the only thing that says "old" is the date the
    // gate exists to distrust, so it must not expire.
    const onlyExpiresAt = { ...agedNonAts, posted_at: "2026-12-15T08:00:00.000Z", last_seen_at: "2026-12-16T08:00:00.000Z" };
    const decision = decideExpiry(onlyExpiresAt, withRead("unproven"));
    expect(decision.expire).toBe(false);
    expect(decision.preserved).toBe(true);
    expect(decision.reason).toContain("not accepted");
  });

  it("keeps both reasons when both rules shield the same row", () => {
    // expires_at passed AND unseen, both shielded: the dry-run log should name both, or it hides which rule saved it.
    const both = { ...agedNonAts, posted_at: "2026-12-15T08:00:00.000Z" };
    const decision = decideExpiry(both, withRead("page_gap"));
    expect(decision.expire).toBe(false);
    expect(decision.reason).toContain("expires_at");
    expect(decision.reason, "the unseen rule's reason must survive too").toContain("a timed-out or partial read is not a miss");
  });
});
