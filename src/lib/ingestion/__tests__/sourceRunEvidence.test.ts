import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { buildSourceRunEvidence, classifyFetchError, TS_INGEST_MAPPING_VERSION } from "../sourceRunEvidence";
import { FAILED_READ_REASONS } from "../fetchEvidence";
import { classifyRead } from "../readAcceptance";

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
    const e = buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 20, mapped: 20 } });
    expect(e.pipeline).toBe("ts");
    expect(e.pages).toEqual([{ index: 0, status: "ok", httpStatus: null, jobsReturned: 20 }]);
    expect(e.mappedJobs).toBe(20);
    expect(e.completeness).toEqual({ complete: false, reason: "total_unknown" });
  });

  it("a declared single-response source is complete only when nothing was dropped in mapping", () => {
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 7, mapped: 7 }, singleResponseSource: true }).completeness)
      .toEqual({ complete: true, reason: "single_response_source" });
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 7, mapped: 5 }, singleResponseSource: true }).completeness.complete).toBe(false);
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 0, mapped: 0 }, singleResponseSource: true }).completeness)
      .toEqual({ complete: false, reason: "empty_without_reported_total" });
  });

  it("a report with no pages is not page evidence: the aggregate page is used and any total is kept", () => {
    // prepareFetchContext creates the report object every adapter writes into, so an adapter that writes nothing
    // leaves `pages` empty. Recording that as `no_pages` said "this fetch produced no pages" about a fetch that
    // fetched and mapped - the opposite of what happened. It falls back to the aggregate single page instead.
    const empty = buildSourceRunEvidence({
      ...base,
      outcome: { ok: true, fetched: 20, mapped: 20 },
      report: { pages: [], reportedTotal: null },
    });
    expect(empty.pages).toEqual([{ index: 0, status: "ok", httpStatus: null, jobsReturned: 20 }]);
    expect(empty.completeness).toEqual({ complete: false, reason: "total_unknown" });

    // A single-request source that reports a total but no page accounting can still earn a complete verdict: the
    // aggregate page's returned count is the fetched count, and the total agrees with both counts.
    const withTotal = buildSourceRunEvidence({
      ...base,
      outcome: { ok: true, fetched: 169, mapped: 169 },
      report: { pages: [], reportedTotal: 169 },
    });
    expect(withTotal.reportedTotal).toBe(169);
    expect(withTotal.completeness).toEqual({ complete: true, reason: "all_pages_ok_total_matches" });

    // And a total that disagrees is still incomplete: the fallback does not invent agreement.
    const mismatch = buildSourceRunEvidence({
      ...base,
      outcome: { ok: true, fetched: 120, mapped: 120 },
      report: { pages: [], reportedTotal: 169 },
    });
    expect(mismatch.completeness).toEqual({ complete: false, reason: "total_mismatch" });
  });

  it("a report with real page attempts is used verbatim, not replaced by the aggregate page", () => {
    const e = buildSourceRunEvidence({
      ...base,
      outcome: { ok: true, fetched: 50, mapped: 50 },
      report: {
        pages: [
          { index: 0, status: "ok", httpStatus: 200, jobsReturned: 25 },
          { index: 1, status: "ok", httpStatus: 200, jobsReturned: 25 },
        ],
        reportedTotal: 50,
      },
    });
    expect(e.pages).toHaveLength(2);
    expect(e.completeness).toEqual({ complete: true, reason: "all_pages_ok_total_matches" });
  });

  it("a failed run is page_error evidence with zero mapped jobs", () => {
    const e = buildSourceRunEvidence({ ...base, outcome: { ok: false } });
    expect(e.pages).toEqual([{ index: 0, status: "error", httpStatus: null, jobsReturned: 0, error: null }]);
    expect(e.mappedJobs).toBe(0);
    expect(e.completeness).toEqual({ complete: false, reason: "page_error" });
  });

  it("scripts/ingest.ts wires evidence best-effort on success and failure, guarded by supabase && !isDryRun", () => {
    const src = fs.readFileSync("scripts/ingest.ts", "utf8");
    expect(src).toContain("@/lib/ingestion/sourceRunEvidence");
    expect(src).toContain("@/lib/ingestion/persistFetchEvidence");
    // Success path passes the evidence object it built once (the guard reads the same object); catch path builds inline.
    const calls = src.match(/await recordSourceEvidence\(supabase, (\{|runEvidence\))/g) || [];
    expect(calls.length).toBe(2); // success path and catch path
    const guards = src.match(/if \(supabase && !isDryRun( && runEvidence)?\) \{\n        await recordSourceEvidence/g) || [];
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

describe("a failed run records the class it met, not a blank", () => {
  // 28 Dec 2026. `lever:tsmg` failed at page 0 on four consecutive fires with `{index:0,status:"error",httpStatus:null,
  // jobsReturned:0}` - an error that could not say whether the board 404'd, timed out, or answered a shape the adapter
  // rejected. 4,527 rows sat in the feed behind it and the only way to learn the cause was to fetch the board by hand.
  it("a timeout is recorded as page_timeout", () => {
    const e = buildSourceRunEvidence({ ...base, outcome: { ok: false, errorClass: "timeout", httpStatus: null } });
    expect(e.pages).toEqual([{ index: 0, status: "timeout", httpStatus: null, jobsReturned: 0, error: "timeout" }]);
    expect(e.completeness).toEqual({ complete: false, reason: "page_timeout" });
  });

  it("a rate limit carries its status", () => {
    const e = buildSourceRunEvidence({ ...base, outcome: { ok: false, errorClass: "rate_limited", httpStatus: 429 } });
    expect(e.pages).toEqual([{ index: 0, status: "rate_limited", httpStatus: 429, jobsReturned: 0, error: "rate_limited" }]);
    expect(e.completeness).toEqual({ complete: false, reason: "page_rate_limited" });
  });

  it("an unplaceable failure stays page_error with whatever status the error carried", () => {
    const e = buildSourceRunEvidence({ ...base, outcome: { ok: false, errorClass: "error", httpStatus: 503 } });
    expect(e.completeness).toEqual({ complete: false, reason: "page_error" });
    expect(e.pages[0].httpStatus).toBe(503);
  });

  it("a failure with no class at all still records page_error, so old callers keep their meaning", () => {
    const e = buildSourceRunEvidence({ ...base, outcome: { ok: false } });
    expect(e.completeness).toEqual({ complete: false, reason: "page_error" });
  });

  it("EVERY class the mapper can produce is still counted as a failed read by the source-health gate", () => {
    // The condition main set: after this change the gate must count the same boards as failing as it does today. A
    // timed-out board used to record `page_error`, which is in FAILED_READ_REASONS; it records `page_timeout` now, so
    // the set has to hold it too or the board silently moves onto the liveness branch and goes quiet.
    const samples: unknown[] = [
      new Error("Timeout after 60s processing TSMG (Lever)"),
      Object.assign(new Error("This operation was aborted"), { name: "AbortError" }),
      Object.assign(new Error("HTTP error 429 (Too Many Requests)"), { httpStatus: 429 }),
      Object.assign(new Error("HTTP error 503 ()"), { httpStatus: 503 }),
      new Error("Unexpected token < in JSON at position 0"),
      null,
      undefined,
    ];
    for (const sample of samples) {
      const mapped = classifyFetchError(sample);
      const e = buildSourceRunEvidence({ ...base, outcome: { ok: false, ...mapped } });
      const reason = e.completeness.complete === false ? e.completeness.reason : "complete";
      expect(FAILED_READ_REASONS.has(reason)).toBe(true);
      expect(classifyRead(false, reason)).toBe("interrupted");
    }
  });

  it("classifyFetchError names the class it can prove and refuses to guess the rest", () => {
    expect(classifyFetchError(new Error("Timeout after 60s processing X")).errorClass).toBe("timeout");
    expect(classifyFetchError(Object.assign(new Error("x"), { name: "TimeoutError" })).errorClass).toBe("timeout");
    expect(classifyFetchError(Object.assign(new Error("HTTP error 429 ()"), { httpStatus: 429 }))).toEqual({ errorClass: "rate_limited", httpStatus: 429 });
    expect(classifyFetchError(Object.assign(new Error("HTTP error 404 ()"), { httpStatus: 404 }))).toEqual({ errorClass: "error", httpStatus: 404 });
    expect(classifyFetchError(new Error("Access disallowed by robots.txt")).errorClass).toBe("error");
    expect(classifyFetchError(undefined)).toEqual({ errorClass: "error", httpStatus: null });
  });
});
