import { describe, expect, it } from "vitest";
import { FETCH_EVIDENCE_VERSION, WHOLE_BOARD_FAMILIES, buildFetchEvidence, evaluateBoardCompleteness, type PageAttempt } from "../fetchEvidence";
import { classifyRead, unseenExpiryAllowed } from "../readAcceptance";

const ok = (index: number, jobs: number): PageAttempt => ({ index, status: "ok", httpStatus: 200, jobsReturned: jobs });
const base = { source: "greenhouse", board: "acme", pipeline: "ts" as const, schemaMappingVersion: "gh-v3", startedAt: "2026-11-30T10:00:00.000Z", finishedAt: "2026-11-30T10:00:02.000Z" };

describe("row 78 fetch evidence (offline contract, unwired)", () => {
  it("is versioned", () => {
    expect(FETCH_EVIDENCE_VERSION).toBe("fetch-evidence-v1");
    expect(buildFetchEvidence({ ...base, pages: [ok(0, 3)], reportedTotal: 3, mappedJobs: 3 }).version).toBe(FETCH_EVIDENCE_VERSION);
  });

  it("single-response board with a matching reported total is complete", () => {
    const e = buildFetchEvidence({ ...base, pages: [ok(0, 3)], reportedTotal: 3, mappedJobs: 3 });
    expect(e.completeness).toEqual({ complete: true, reason: "all_pages_ok_total_matches" });
  });

  it("multi-page board is complete only when pages are contiguous and the total matches", () => {
    expect(evaluateBoardCompleteness({ pages: [ok(0, 20), ok(1, 20), ok(2, 5)], reportedTotal: 45, mappedJobs: 45 }).complete).toBe(true);
    expect(evaluateBoardCompleteness({ pages: [ok(0, 20), ok(2, 5)], reportedTotal: 25, mappedJobs: 25 })).toEqual({ complete: false, reason: "page_gap" });
    expect(evaluateBoardCompleteness({ pages: [ok(0, 20), ok(1, 20)], reportedTotal: 45, mappedJobs: 40 })).toEqual({ complete: false, reason: "total_mismatch" });
  });

  it("any failed, rate-limited or timed-out page makes it incomplete with that reason", () => {
    for (const status of ["error", "rate_limited", "timeout"] as const) {
      const r = evaluateBoardCompleteness({ pages: [ok(0, 20), { index: 1, status, httpStatus: status === "rate_limited" ? 429 : null, jobsReturned: 0 }], reportedTotal: 40, mappedJobs: 20 });
      expect(r).toEqual({ complete: false, reason: `page_${status}` });
    }
  });

  it("a zero-job response is never proof of an empty board unless the source reported total 0", () => {
    expect(evaluateBoardCompleteness({ pages: [ok(0, 0)], reportedTotal: null, mappedJobs: 0 })).toEqual({ complete: false, reason: "empty_without_reported_total" });
    expect(evaluateBoardCompleteness({ pages: [ok(0, 0)], reportedTotal: 0, mappedJobs: 0 })).toEqual({ complete: true, reason: "all_pages_ok_total_matches" });
  });

  it("no reported total: complete only for a source declared single-response", () => {
    expect(evaluateBoardCompleteness({ pages: [ok(0, 7)], reportedTotal: null, mappedJobs: 7 })).toEqual({ complete: false, reason: "total_unknown" });
    expect(evaluateBoardCompleteness({ pages: [ok(0, 7)], reportedTotal: null, mappedJobs: 7, singleResponseSource: true })).toEqual({ complete: true, reason: "single_response_source" });
    expect(evaluateBoardCompleteness({ pages: [ok(0, 7), ok(1, 1)], reportedTotal: null, mappedJobs: 8, singleResponseSource: true }).complete).toBe(false);
  });

  // ---- The whole-board label (29 Dec 2026) -----------------------------------------------------------
  //
  // 8,889 boards sat in `total_unknown` because their adapter enumerates the whole listing in one request and the
  // board publishes no total. `total_unknown` says "we cannot tell"; for these families we can. The label changes,
  // the verdict does not: every cell below asserts `complete: false`, because a read with no provider-proven total
  // may not close rows - the Python row-80 gate refuses the same evidence and the two lanes must agree.

  it("a whole-board family with no total is labelled, and is still not complete", () => {
    expect(evaluateBoardCompleteness({ pages: [ok(0, 211)], reportedTotal: null, mappedJobs: 211, family: "workable" })).toEqual({
      complete: false,
      reason: "whole_board_no_total",
    });
  });

  it("a family that is not declared stays total_unknown, so the label cannot spread by accident", () => {
    expect(evaluateBoardCompleteness({ pages: [ok(0, 211)], reportedTotal: null, mappedJobs: 211, family: "greenhouse" })).toEqual({
      complete: false,
      reason: "total_unknown",
    });
    expect(evaluateBoardCompleteness({ pages: [ok(0, 211)], reportedTotal: null, mappedJobs: 211 })).toEqual({
      complete: false,
      reason: "total_unknown",
    });
  });

  it("the label never masks a failure, a gap, a cap or a mapping loss", () => {
    const failed = evaluateBoardCompleteness({
      pages: [ok(0, 20), { index: 1, status: "timeout", httpStatus: null, jobsReturned: 0 }],
      reportedTotal: null, mappedJobs: 20, family: "lever",
    });
    expect(failed).toEqual({ complete: false, reason: "page_timeout" });
    expect(evaluateBoardCompleteness({ pages: [ok(0, 20), ok(2, 5)], reportedTotal: null, mappedJobs: 25, family: "lever" })).toEqual({ complete: false, reason: "page_gap" });
    expect(evaluateBoardCompleteness({ pages: [ok(0, 20)], reportedTotal: null, mappedJobs: 20, capped: true, family: "lever" })).toEqual({ complete: false, reason: "capped" });
    expect(evaluateBoardCompleteness({ pages: [ok(0, 23)], reportedTotal: null, mappedJobs: 18, family: "workable" })).toEqual({ complete: false, reason: "mapping_loss" });
  });

  it("a declared family that reports a total is judged on the total, not on the label", () => {
    expect(evaluateBoardCompleteness({ pages: [ok(0, 40)], reportedTotal: 40, mappedJobs: 40, family: "workable" })).toEqual({
      complete: true,
      reason: "all_pages_ok_total_matches",
    });
    expect(evaluateBoardCompleteness({ pages: [ok(0, 40)], reportedTotal: 41, mappedJobs: 40, family: "workable" })).toEqual({
      complete: false,
      reason: "total_mismatch",
    });
  });

  it("every declared family carries a proof sentence, so a family cannot arrive as a bare boolean", () => {
    for (const [family, proof] of WHOLE_BOARD_FAMILIES) {
      expect(proof.length, `${family} has no proof sentence`).toBeGreaterThan(60);
      expect(proof.trim(), `${family}'s proof is blank`).not.toBe("");
    }
    expect(WHOLE_BOARD_FAMILIES.size).toBe(7);
  });

  it("the read-acceptance verdict separates whole-from-unproven, and neither closes rows", () => {
    expect(classifyRead(false, "whole_board_no_total")).toBe("whole_board");
    expect(classifyRead(false, "total_unknown")).toBe("unproven");
    expect(unseenExpiryAllowed("whole_board")).toBe(false);
    expect(unseenExpiryAllowed("unproven")).toBe(false);
  });

  it("a page cap or run cap hit is incomplete even when every page was ok", () => {
    expect(evaluateBoardCompleteness({ pages: [ok(0, 20)], reportedTotal: 20, mappedJobs: 20, capped: true })).toEqual({ complete: false, reason: "capped" });
  });

  it("jobs dropped by mapping make the board incomplete (no silent shrink)", () => {
    expect(evaluateBoardCompleteness({ pages: [ok(0, 10)], reportedTotal: 10, mappedJobs: 8 })).toEqual({ complete: false, reason: "total_mismatch" });
  });

  it("no pages recorded is incomplete", () => {
    expect(evaluateBoardCompleteness({ pages: [], reportedTotal: 0, mappedJobs: 0 })).toEqual({ complete: false, reason: "no_pages" });
  });

  it("evidence keeps pipeline, schema mapping version and timestamps verbatim; invalid timestamps are rejected", () => {
    const e = buildFetchEvidence({ ...base, pipeline: "python", pages: [ok(0, 1)], reportedTotal: 1, mappedJobs: 1 });
    expect(e).toMatchObject({ pipeline: "python", schemaMappingVersion: "gh-v3", startedAt: base.startedAt, finishedAt: base.finishedAt, source: "greenhouse", board: "acme" });
    expect(() => buildFetchEvidence({ ...base, startedAt: "nope", pages: [ok(0, 1)], reportedTotal: 1, mappedJobs: 1 })).toThrow(/startedAt/);
    expect(() => buildFetchEvidence({ ...base, finishedAt: "2026-11-30T09:00:00.000Z", pages: [ok(0, 1)], reportedTotal: 1, mappedJobs: 1 })).toThrow(/before/);
    expect(() => buildFetchEvidence({ ...base, schemaMappingVersion: "", pages: [ok(0, 1)], reportedTotal: 1, mappedJobs: 1 })).toThrow(/schemaMappingVersion/);
  });

  it("does not mutate its input", () => {
    const pages = [ok(1, 5), ok(0, 20)];
    const copy = JSON.parse(JSON.stringify(pages));
    evaluateBoardCompleteness({ pages, reportedTotal: 25, mappedJobs: 25 });
    expect(pages).toEqual(copy);
  });
});

describe("total_unassertable: the adapter cannot report a total (29 Dec 2026)", () => {
  const board = { pages: [ok(0, 40)], reportedTotal: null, mappedJobs: 40 };

  it("records the adapter's own declaration as its own reason, not as total_unknown", () => {
    const e = evaluateBoardCompleteness({ ...board, cannotReportTotal: true });
    expect(e).toEqual({ complete: false, reason: "total_unassertable" });
  });

  it("stays total_unknown when the adapter has not declared it - a missing total is not a declaration", () => {
    expect(evaluateBoardCompleteness({ ...board })).toEqual({ complete: false, reason: "total_unknown" });
  });

  it("never closes a row, whatever it says", () => {
    const e = evaluateBoardCompleteness({ ...board, cannotReportTotal: true });
    expect(e.complete).toBe(false);
    expect(classifyRead(e.complete, e.reason)).toBe("unproven");
    expect(unseenExpiryAllowed(classifyRead(e.complete, e.reason))).toBe(false);
  });

  it("does not displace a whole-board family, which has the stronger fact", () => {
    const family = [...WHOLE_BOARD_FAMILIES.keys()][0];
    expect(evaluateBoardCompleteness({ ...board, family, cannotReportTotal: true }))
      .toEqual({ complete: false, reason: "whole_board_no_total" });
  });

  it("is not a failed read: the board answered, it just cannot be bounded", () => {
    const e = evaluateBoardCompleteness({ ...board, cannotReportTotal: true });
    expect(classifyRead(e.complete, e.reason)).not.toBe("interrupted");
  });
});

describe("a failed page carries its cause (29 Dec 2026)", () => {
  const err = (index: number, error?: string | null) => ({ index, status: "error" as const, httpStatus: null, jobsReturned: 0, ...(error === undefined ? {} : { error }) });

  it("keeps the message through the evidence row", () => {
    const e = buildFetchEvidence({ ...base, pages: [err(0, "HTTP 503 from the board")], reportedTotal: null, mappedJobs: 0 });
    expect(e.pages[0].error).toBe("HTTP 503 from the board");
    expect(e.completeness.reason).toBe("page_error");
  });

  it("still accepts a page with no cause, because old rows have none", () => {
    const e = buildFetchEvidence({ ...base, pages: [err(0)], reportedTotal: null, mappedJobs: 0 });
    expect(e.pages[0].error).toBeUndefined();
    expect(e.completeness.reason).toBe("page_error");
  });

  it("tells a page-cap truncation from a refusal in the same status", () => {
    const cap = buildFetchEvidence({ ...base, pages: [err(0, "page cap reached at 20 with a full page in hand: the board answered, the walk stopped")], reportedTotal: null, mappedJobs: 0 });
    const refused = buildFetchEvidence({ ...base, pages: [err(0, "HTTP 429 from the board")], reportedTotal: null, mappedJobs: 0 });
    expect(cap.pages[0].status).toBe(refused.pages[0].status);
    expect(cap.pages[0].error).not.toBe(refused.pages[0].error);
    expect(String(cap.pages[0].error)).toContain("page cap");
  });
});
