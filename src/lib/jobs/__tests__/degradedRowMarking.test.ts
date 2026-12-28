import { describe, expect, it } from "vitest";
import type { Relaxation } from "@/lib/checklist/tierContinuation";
import { clausesOf, droppedFilters, markDegradedRows, type RowProvenance } from "@/lib/jobs/degradedRowMarking";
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

describe("a backup read that dropped filters names them on its own rows", () => {
  const dropped = ["work_model"] as Relaxation[];
  const mark = (own: RowProvenance | null, ids = ["a"]) =>
    markDegradedRows([{ id: "a" }], own && new Map([["a", own]]), "pool-timeout-fallback", { ids: new Set(ids), dropped })!.get("a");

  it.each([["unmarked", null], ["marked strict", { tier: 0, relaxations: [] }]])("a row that was %s", (_what, own) => {
    expect(mark(own)).toEqual({ tier: 1, relaxations: [DEGRADED_RELAXATION, "work_model"] });
  });

  it("a row with a more specific reason keeps it", () => {
    expect(mark({ tier: 2, relaxations: ["job_type"] })).toEqual({ tier: 2, relaxations: ["job_type"] });
  });

  it.each([["unmarked", undefined], ["marked strict", { tier: 0, relaxations: [] }]])("a row that was %s is not strict when the names are not known", (_what, own) => {
    const marked = markDegradedRows([{ id: "a" }], own && new Map([["a", own]]), "pool-timeout-fallback", { ids: new Set(["a"]), dropped: null });
    expect(marked!.get("a")).toEqual({ tier: 1, relaxations: [DEGRADED_RELAXATION] });
  });

  it("a row of another read keeps its mark", () => {
    expect(mark({ tier: 0, relaxations: [] }, ["b"])).toEqual({ tier: 0, relaxations: [] });
    expect(mark(null, ["b"])).toEqual({ tier: 1, relaxations: [DEGRADED_RELAXATION] });
  });
});

describe("the dropped filters come from the two queries", () => {
  const strict = clausesOf((db) => db.from("jobs").eq("status", "active").or("title.ilike.%nurse%").in("job_type", ["full-time"])
    .eq("visa_sponsorship", true).or("and(or(notice_days.is.null,notice_days.lte.30))").or("and(posted_at.is.null,id.lt.7)").order("posted_at"));
  const read = clausesOf((db) => db.from("jobs").eq("status", "active").or("job_type.eq.full-time").limit(5));
  const names = { search: ["or([\"title.ilike.%nurse%\"])"], job_type: ["in([\"job_type\",[\"full-time\"]])"] };

  it("a filter that nobody listed is named by its column", () => {
    expect(droppedFilters(strict, read, ["job_type"], names)).toEqual(["search", "visa_sponsorship", "notice_days"]);
  });

  it("the page's position in the list is not a filter, and a filter kept in another form is not named", () => {
    const found = droppedFilters(strict, read, ["job_type"], names);
    expect(found).not.toContain("posted_at");
    expect(found).not.toContain("job_type");
  });
});
