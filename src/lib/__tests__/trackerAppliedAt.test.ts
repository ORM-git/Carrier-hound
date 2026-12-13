import { describe, expect, it } from "vitest";
import { computeAppliedAtPatch } from "../tracker/appliedAt";
import type { TrackedApplication } from "../tracker/types";

const CONFIRMED_AT = "2026-12-13T09:40:00.000Z";

function makeRow(overrides: Partial<TrackedApplication> = {}): TrackedApplication {
  return {
    id: "row-1",
    jobId: "job-1",
    company: "Acme",
    title: "Engineer",
    stage: "saved",
    notes: "keep me",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    ...overrides,
  };
}

describe("computeAppliedAtPatch", () => {
  it("fills a missing date on a saved row, with only appliedAt in the patch", () => {
    const row = makeRow({ stage: "saved" });
    const snapshot = structuredClone(row);
    const patch = computeAppliedAtPatch(row, CONFIRMED_AT);
    expect(patch).toEqual({ appliedAt: CONFIRMED_AT });
    expect(Object.keys(patch!)).toEqual(["appliedAt"]);
    expect(patch).not.toHaveProperty("stage");
    expect(row).toEqual(snapshot);
  });

  it("fills a missing date on an interview row without changing its stage", () => {
    const row = makeRow({ stage: "interview" });
    const snapshot = structuredClone(row);
    const patch = computeAppliedAtPatch(row, CONFIRMED_AT);
    expect(patch).toEqual({ appliedAt: CONFIRMED_AT });
    expect(Object.keys(patch!)).toEqual(["appliedAt"]);
    expect(patch).not.toHaveProperty("stage");
    expect(row).toEqual(snapshot);
    expect(row.stage).toBe("interview");
  });

  it("returns no change when the row already has a date", () => {
    const row = makeRow({ stage: "applied", appliedAt: "2026-12-05T00:00:00.000Z" });
    const snapshot = structuredClone(row);
    expect(computeAppliedAtPatch(row, CONFIRMED_AT)).toBeNull();
    expect(row).toEqual(snapshot);
  });
});
