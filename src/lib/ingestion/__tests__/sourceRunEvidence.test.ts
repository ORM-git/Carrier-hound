import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { buildSourceRunEvidence, TS_INGEST_MAPPING_VERSION } from "../sourceRunEvidence";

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
    const guards = src.match(/if \(supabase && !isDryRun\) \{\n        (?:seenEvidence = )?await recordSourceEvidence/g) || [];
    expect(guards.length).toBe(2);
    // QA: the whole block is try/catch'd, the rpc await is timeboxed, and a missing
    // function disables evidence for the rest of the run instead of warning per source.
    expect(src).toContain("evidence build failed (non-fatal)");
    expect(src).toContain("evidence rpc timed out after");
    expect(src).toContain("fetchEvidenceDisabled = true");
    expect(src).toContain("persist failed (non-fatal)");
  });
});
