import { describe, expect, it } from "vitest";
import type { Relaxation } from "@/lib/checklist/tierContinuation";
import { markDegradedRows, type RowProvenance } from "@/lib/jobs/degradedRowMarking";
import { DEGRADED_RELAXATION } from "@/lib/jobs/relaxationLadder";

// Owner, 14 Dec: a pool fallback that widens the list says so on its rows, not in a banner above them. The other half
// of that rule is that a row which already knows why it is here keeps its own, more specific reason.
describe("a pool fallback marks the rows it served", () => {
  it("marks every row that carried no reason of its own", () => {
    const marked = markDegradedRows([{ id: "a" }, { id: "b" }], null, "pool-timeout")!;
    expect(marked.get("a")).toEqual({ tier: 1, relaxations: [DEGRADED_RELAXATION] });
    expect(marked.get("b")).toEqual({ tier: 1, relaxations: [DEGRADED_RELAXATION] });
  });

  it("leaves a row that already carries its own rungs exactly as it was, and marks only the others", () => {
    const own: RowProvenance = { tier: 2, relaxations: ["job_type" as Relaxation] };
    const provenance = new Map<string, RowProvenance>([["relaxed-row", own]]);
    const marked = markDegradedRows([{ id: "relaxed-row" }, { id: "plain-row" }], provenance, "pool-timeout")!;
    expect(marked.get("relaxed-row")).toEqual({ tier: 2, relaxations: ["job_type"] });
    expect(marked.get("relaxed-row")).toBe(own);
    expect(marked.get("plain-row")).toEqual({ tier: 1, relaxations: [DEGRADED_RELAXATION] });
  });

  it("marks nothing on a clean answer", () => {
    expect(markDegradedRows([{ id: "a" }], null, null)).toBeNull();
    const provenance = new Map<string, RowProvenance>();
    expect(markDegradedRows([{ id: "a" }], provenance, undefined)!.size).toBe(0);
  });

});
