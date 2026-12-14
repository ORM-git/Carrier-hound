import { describe, expect, it } from "vitest";
import { passesFilter, relaxedBy, type RelaxationCarrier } from "../relaxedRow";

/**
 * Owner, 14 Dec, measured live: category=engineering + part-time answered 25 rows with rung "job_type", 20 of them
 * relaxed, and the page rendered 5. The client re-applies every filter to the rows it receives, so the server's
 * deliberately relaxed row was dropped before it could carry its "Broader match" pill.
 */
describe("a relaxed row survives the client's own copy of the filter", () => {
  // Typed as carriers so the no-provenance fixture is legal: an object with no properties in common with
  // RelaxationCarrier is rejected by tsc's weak-type rule, which is what redded the Static job.
  const strict: { id: string } & RelaxationCarrier = { id: "a", tierProvenance: { tier: 0, relaxations: [] as string[] } };
  const relaxedType: { id: string } & RelaxationCarrier = { id: "b", tierProvenance: { tier: 1, relaxations: ["job_type"] } };
  const noProvenance: { id: string } & RelaxationCarrier = { id: "c" };

  it("a row that says the filter relaxed passes it; a strict row still has to match", () => {
    const matches = (row: { id: string }) => row.id === "a";
    expect(passesFilter(relaxedType, "job_type", () => false)).toBe(true);
    expect(passesFilter(strict, "job_type", matches)).toBe(true);
    expect(passesFilter(noProvenance, "job_type", () => false)).toBe(false);
  });

  it("only the filter that actually gave way is bypassed", () => {
    // A job-type relaxation must not smuggle a row past the level, place or date filters.
    expect(relaxedBy(relaxedType, "job_type")).toBe(true);
    for (const other of ["seniority", "place", "work_model", "date", "other_countries", "role"] as const) {
      expect(relaxedBy(relaxedType, other)).toBe(false);
      expect(passesFilter(relaxedType, other, () => false)).toBe(false);
    }
  });

  it("a row with no provenance, a null one or an empty list is a strict row", () => {
    expect(relaxedBy(null, "job_type")).toBe(false);
    expect(relaxedBy(undefined, "job_type")).toBe(false);
    expect(relaxedBy({}, "job_type")).toBe(false);
    expect(relaxedBy({ tierProvenance: { tier: 1, relaxations: [] } }, "job_type")).toBe(false);
    expect(relaxedBy({ tierProvenance: { tier: 1 } }, "job_type")).toBe(false);
  });
});

describe("the feed page wires every rung the server can relax", () => {
  // A wiring guard, not a behaviour test: the six filters the ladder can step down are the six places the page used to
  // drop a relaxed row, and a new filter added there without this call is the same bug again in a new place.
  it("the page's own copy of each filter goes through passesFilter", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/app/jobs/page.tsx", "utf8");
    for (const rung of ["other_countries", "place", "work_model", "seniority", "job_type", "date"]) {
      expect(src.includes(`passesFilter(job, "${rung}"`) || src.includes(`passesFilter(job, "${rung}",`)).toBe(true);
    }
    // seniority is used twice: the Level box and the Experience box are one filter on the server.
    expect(src.split('passesFilter(job, "seniority"').length - 1).toBe(2);
  });
});
