import { describe, it, expect } from "vitest";
import { parseArgs, classifyRow, emptyTally, tallyResult, shouldAbort } from "../../../../scripts/backfill-work-authorization";
import { extractWorkAuthorizationRequirements } from "../workAuthorizationRequirements";

describe("work authorization backfill", () => {
  it("uses the same extractor as ingest", () => {
    const d = "We are unable to sponsor visas. Applicants must be a US citizen.";
    expect(classifyRow(d)).toEqual(extractWorkAuthorizationRequirements({ description: d }));
    expect(classifyRow(d).sponsorship.status).toBe("stated_no");
    expect(classifyRow(d).citizenship.status).toBe("requirement_stated");
  });
  it("a missing description still yields a non-null object, so a re-run does not pick the row up again", () => {
    const r = classifyRow(null);
    expect(r.version).toBe("work-authorization-requirements-v1");
    expect(r.sponsorship.status).toBeNull();
  });
  it("defaults are a dry run with bounded sizes; bad numbers throw", () => {
    const o = parseArgs([]);
    expect(o.write).toBe(false);
    expect(o.concurrency).toBeLessThanOrEqual(8);
    expect(() => parseArgs(["--batch", "5000"])).toThrow();
    expect(parseArgs(["--write", "--max-rows", "10"]).write).toBe(true);
  });
  it("tallies and aborts on a high error rate or repeated slow batches", () => {
    const t = emptyTally();
    tallyResult(t, classifyRow("Visa sponsorship is available."));
    expect(t.byField.sponsorship.stated_yes).toBe(1);
    const o = parseArgs(["--write"]);
    t.updated = 150; t.failed = 60;
    expect(shouldAbort(t, 0, o)).toMatch(/error rate/);
    t.failed = 1;
    expect(shouldAbort(t, 0, o)).toBeNull();
    expect(shouldAbort(t, 5, o)).toMatch(/slower/);
  });
});
