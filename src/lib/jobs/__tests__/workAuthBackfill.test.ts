import { describe, it, expect } from "vitest";
import { parseArgs, classifyRow, emptyTally, tallyResult, shouldAbort, rowsToWrite, staleVersionOrNullFilter, type WorkItem } from "../../../../scripts/backfill-work-authorization";
import { extractWorkAuthorizationRequirements, STALE_WORK_AUTH_VERSIONS, WORK_AUTH_REQUIREMENTS_VERSION } from "../workAuthorizationRequirements";

describe("work authorization backfill", () => {
  it("uses the same extractor as ingest", () => {
    const d = "We are unable to sponsor visas. Active TS/SCI clearance required.";
    expect(classifyRow(d)).toEqual(extractWorkAuthorizationRequirements({ description: d }));
    expect(classifyRow(d)!.sponsorship.status).toBe("stated_no");
    expect(classifyRow(d)!.clearance.status).toBe("requirement_stated");
  });
  it("a row with no description text returns null, so it is never stamped as not stated", () => {
    expect(classifyRow(null)).toBeNull();
    expect(classifyRow(undefined)).toBeNull();
    expect(classifyRow("")).toBeNull();
    expect(classifyRow("   \n\t ")).toBeNull();
  });
  it("rows with no text are held back from the write plan; classified rows are kept", () => {
    const text = "Visa sponsorship is available.";
    const items: WorkItem[] = [
      { id: "a", result: classifyRow(text), hadText: true },
      { id: "b", result: classifyRow(null), hadText: false },
      { id: "c", result: classifyRow(""), hadText: false },
    ];
    expect(rowsToWrite(items).map((w) => w.id)).toEqual(["a"]);
  });
  it("defaults are a dry run with bounded sizes; bad numbers throw", () => {
    const o = parseArgs([]);
    expect(o.write).toBe(false);
    expect(o.concurrency).toBeLessThanOrEqual(8);
    expect(() => parseArgs(["--batch", "5000"])).toThrow();
    expect(parseArgs(["--write", "--max-rows", "10"]).write).toBe(true);
  });
  it("stamps the current classifier version, and knows which versions are stale", () => {
    expect(WORK_AUTH_REQUIREMENTS_VERSION).toBe("work-authorization-requirements-v2");
    expect(classifyRow("Active TS/SCI clearance required.")!.version).toBe(WORK_AUTH_REQUIREMENTS_VERSION);
    expect(STALE_WORK_AUTH_VERSIONS).toContain("work-authorization-requirements-v1");
    expect(STALE_WORK_AUTH_VERSIONS).not.toContain(WORK_AUTH_REQUIREMENTS_VERSION);
  });
  it("restamping is off by default, and its filter covers NULL rows and every stale version", () => {
    expect(parseArgs([]).restampStaleVersion).toBe(false);
    expect(parseArgs(["--restamp-stale-version"]).restampStaleVersion).toBe(true);
    const f = staleVersionOrNullFilter();
    expect(f).toContain("work_authorization_requirements.is.null");
    for (const v of STALE_WORK_AUTH_VERSIONS) expect(f).toContain(`work_authorization_requirements->>version.eq.${v}`);
    expect(f).not.toContain(WORK_AUTH_REQUIREMENTS_VERSION);
  });
  it("tallies and aborts on a high error rate or repeated slow batches", () => {
    const t = emptyTally();
    expect(t.noDescription).toBe(0);
    expect(t.raced).toBe(0);
    tallyResult(t, classifyRow("Visa sponsorship is available.")!);
    expect(t.byField.sponsorship.stated_yes).toBe(1);
    const o = parseArgs(["--write"]);
    t.updated = 150; t.failed = 60;
    expect(shouldAbort(t, 0, o)).toMatch(/error rate/);
    t.failed = 1;
    expect(shouldAbort(t, 0, o)).toBeNull();
    expect(shouldAbort(t, 5, o)).toMatch(/slower/);
  });
});
