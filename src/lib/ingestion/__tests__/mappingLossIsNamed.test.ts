// Row 428 (29 Dec 2026): a board that answered, published no total, and lost rows in mapping was reported as
// `total_unknown` - which reads as "the source publishes no count" and says nothing about the rows we threw away. The
// two are different facts, and only one of them is our own fault.
import { describe, expect, it } from "vitest";
import { evaluateBoardCompleteness } from "../fetchEvidence";
import { closeAllowedByVerdict, TOTAL_UNKNOWN_CLOSES } from "../expiryGate";
import { classifyRead } from "../readAcceptance";

const ok = (index: number, jobsReturned: number) => ({ index, status: "ok" as const, httpStatus: 200, jobsReturned });

describe("row 428: a mapping loss is not 'total unknown'", () => {
  it("returned 23, mapped 18, no reported total: the loss is named", () => {
    const verdict = evaluateBoardCompleteness({ pages: [ok(0, 23)], reportedTotal: null, mappedJobs: 18 });
    expect(verdict).toEqual({ complete: false, reason: "mapping_loss" });
    expect(verdict.complete === false && verdict.reason).not.toBe("total_unknown");
  });

  it("returned 23, mapped 23, no reported total: still total_unknown, unchanged", () => {
    expect(evaluateBoardCompleteness({ pages: [ok(0, 23)], reportedTotal: null, mappedJobs: 23 }))
      .toEqual({ complete: false, reason: "total_unknown" });
  });

  it("a source that reports a total keeps its own reason for the same loss", () => {
    // With a total in hand the arithmetic is checked against it and a drop is `total_mismatch`. That name is not
    // changed by this card: it already says the numbers did not add up.
    expect(evaluateBoardCompleteness({ pages: [ok(0, 23)], reportedTotal: 23, mappedJobs: 18 }))
      .toEqual({ complete: false, reason: "total_mismatch" });
  });

  it("a single-response source that lost rows is not a complete single-response read", () => {
    expect(evaluateBoardCompleteness({
      pages: [ok(0, 23)], reportedTotal: null, mappedJobs: 18, singleResponseSource: true,
    })).toEqual({ complete: false, reason: "mapping_loss" });
    // And the exemption still fires when nothing was lost.
    expect(evaluateBoardCompleteness({
      pages: [ok(0, 23)], reportedTotal: null, mappedJobs: 23, singleResponseSource: true,
    })).toEqual({ complete: true, reason: "single_response_source" });
  });

  it("the new reason is at least as strict as total_unknown wherever a verdict is read", () => {
    const loss = evaluateBoardCompleteness({ pages: [ok(0, 23)], reportedTotal: null, mappedJobs: 18 });
    const unknown = evaluateBoardCompleteness({ pages: [ok(0, 23)], reportedTotal: null, mappedJobs: 23 });
    // The expiry gate may let a total_unknown read close rows when its switch is on; a mapping loss never may.
    for (const totalUnknownCloses of [false, true]) {
      expect(closeAllowedByVerdict(loss, totalUnknownCloses)).toBe(false);
    }
    // The switch can let a total_unknown read close rows; the loss cannot be closed by any setting of it.
    expect(closeAllowedByVerdict(unknown, true)).toBe(true);
    expect(closeAllowedByVerdict(unknown, TOTAL_UNKNOWN_CLOSES)).toBe(false);
    // And it reads as unproven, not as an interruption: the read finished, so it is not a failed board.
    expect(classifyRead(false, "mapping_loss")).toBe("unproven");
  });
});
