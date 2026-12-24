import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { buildSourceRunEvidence, TS_INGEST_MAPPING_VERSION } from "../sourceRunEvidence";

function runSummary() {
  return {
    startedAt: "2026-12-11T06:43:12.652Z",
    completedAt: "2026-12-11T07:46:57.864Z",
    durationSeconds: 3825,
    totalInserted: 1, totalUpdated: 0, totalFailed: 0, totalWarnings: 0,
    writeErrorBudgetExceeded: false,
    sources: [{ sourceId: "greenhouse:acme", type: "greenhouse", inserted: 1, updated: 0 }],
  };
}

const base = { source: "greenhouse", board: "acme", startedAt: "2026-11-30T10:00:00.000Z", finishedAt: "2026-11-30T10:00:02.000Z" };

describe("row 78 source-run evidence wiring helper", () => {
  it("pins the TS pipeline mapping version", () => {
    expect(TS_INGEST_MAPPING_VERSION).toBe("ts-ingest-map-v1");
  });

  it("a successful run without a single-response declaration is honestly incomplete (total_unknown)", () => {
    const e = buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 20, mapped: 18 } });
    expect(e.pipeline).toBe("ts");
    expect(e.pages).toEqual([{ index: 0, status: "ok", httpStatus: null, jobsReturned: 20 }]);
    expect(e.mappedJobs).toBe(18);
    expect(e.completeness).toEqual({ complete: false, reason: "total_unknown" });
  });

  it("a declared single-response source is complete only when nothing was dropped in mapping", () => {
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 7, mapped: 7 }, singleResponseSource: true }).completeness)
      .toEqual({ complete: true, reason: "single_response_source" });
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 7, mapped: 5 }, singleResponseSource: true }).completeness.complete).toBe(false);
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 0, mapped: 0 }, singleResponseSource: true }).completeness)
      .toEqual({ complete: false, reason: "empty_without_reported_total" });
  });

  it("a declared single-response source whose adapter recorded no page attempt is modeled as its one page", () => {
    // The production shape for ashby, workable and lever: the adapter makes one request and records nothing, and the
    // ingest now hands this layer an empty page list (it used to hand it undefined). Without this the declaration would
    // be inert - completeness needs one page - and 3,156 ashby boards would stay unprovable while the Python lane
    // called the same boards complete.
    const e = buildSourceRunEvidence({
      ...base,
      outcome: { ok: true, fetched: 42, mapped: 42 },
      report: { pages: [], reportedTotal: null },
      singleResponseSource: true,
    });
    expect(e.pages).toEqual([{ index: 0, status: "ok", httpStatus: null, jobsReturned: 42 }]);
    expect(e.completeness).toEqual({ complete: true, reason: "single_response_source" });
  });

  it("the synthetic page is only for a declared source: an undeclared one with no recorded page is no_pages", () => {
    // "We did not look" and "we looked and cannot prove it" are different claims, and the difference is the whole
    // reason the guard exists. An undeclared adapter that records nothing keeps the empty list.
    const e = buildSourceRunEvidence({
      ...base,
      outcome: { ok: true, fetched: 42, mapped: 42 },
      report: { pages: [], reportedTotal: null },
    });
    expect(e.pages).toEqual([]);
    expect(e.completeness).toEqual({ complete: false, reason: "no_pages" });
  });

  it("a declared source that did record pages keeps them: the declaration never overrides real evidence", () => {
    const e = buildSourceRunEvidence({
      ...base,
      outcome: { ok: true, fetched: 12, mapped: 12 },
      report: {
        pages: [
          { index: 0, status: "ok", httpStatus: 200, jobsReturned: 10 },
          { index: 1, status: "ok", httpStatus: 200, jobsReturned: 2 },
        ],
        reportedTotal: null,
      },
      singleResponseSource: true,
    });
    expect(e.pages).toHaveLength(2);
    expect(e.completeness.complete).toBe(false);
  });

  it("a failed run is page_error evidence with zero mapped jobs", () => {
    const e = buildSourceRunEvidence({ ...base, outcome: { ok: false } });
    expect(e.pages).toEqual([{ index: 0, status: "error", httpStatus: null, jobsReturned: 0 }]);
    expect(e.mappedJobs).toBe(0);
    expect(e.completeness).toEqual({ complete: false, reason: "page_error" });
  });

  it("scripts/ingest.ts wires evidence best-effort on success and failure, guarded by supabase && !isDryRun", () => {
    const src = fs.readFileSync("scripts/ingest.ts", "utf8");
    expect(src).toContain("@/lib/ingestion/sourceRunEvidence");
    expect(src).toContain("@/lib/ingestion/persistFetchEvidence");
    const calls = src.match(/await recordSourceEvidence\(supabase, \{/g) || [];
    expect(calls.length).toBe(2); // success path and catch path
    const guards = src.match(/if \(supabase && !isDryRun\) \{\n        await recordSourceEvidence/g) || [];
    expect(guards.length).toBe(2);
    // QA: the whole block is try/catch'd, the rpc await is timeboxed, and a missing
    // function disables evidence for the rest of the run instead of warning per source.
    expect(src).toContain("evidence rpc timed out after");
  });

  // The two log strings this test used to grep for ("evidence build failed (non-fatal)", "persist failed
  // (non-fatal)") were replaced by a real fix that reports the same failures through recordDegradation.
  // Grepping the text could only ever fire on that rename, so the wiring is asserted as behaviour: the
  // failure is caught, it reaches the run record, and the run does not abort.
  it("an evidence build failure is caught, recorded, and does not abort the run", async () => {
    vi.resetModules();
    const mod = await import("../../../../scripts/ingest");
    mod.__setIngestRunsCapabilityForTests(true);
    // Any property read throws, which is what a malformed input does to buildSourceRunEvidence.
    const exploding = new Proxy({}, { get() { throw new Error("build boom"); } });
    await expect(mod.recordSourceEvidence({} as any, exploding as any)).resolves.toBeUndefined();

    const inserted: any[] = [];
    const db = { from: () => ({ insert: (rows: any[]) => { inserted.push(...rows); return Promise.resolve({ error: null }); } }) };
    await mod.recordIngestRun(db as any, runSummary() as any, { isDryRun: false, isShardedRun: true, isScheduledRun: true });
    expect(inserted[0].status).toBe("warning");
    expect(String(inserted[0].error)).toContain("fetch evidence");
  });

  it("a persist failure is recorded, and a missing function disables evidence for the rest of the run", async () => {
    vi.resetModules();
    const mod = await import("../../../../scripts/ingest");
    let rpcCalls = 0;
    const db = { rpc: () => { rpcCalls += 1; return Promise.resolve({ error: { message: "function record_job_fetch_evidence does not exist" } }); } };
    const input = { ...base, outcome: { ok: true, fetched: 1, mapped: 1 } };
    await mod.recordSourceEvidence(db as any, input as any);
    expect(rpcCalls).toBe(1);
    // A missing function disables evidence for the rest of the run instead of warning once per source.
    await mod.recordSourceEvidence(db as any, input as any);
    expect(rpcCalls).toBe(1);
  });
});
