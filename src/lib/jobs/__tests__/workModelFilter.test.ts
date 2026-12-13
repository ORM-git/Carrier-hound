import { describe, expect, it } from "vitest";
import { workModelClauses } from "@/lib/jobs/workModelFilter";
import { WORK_MODEL_FILTER_LABELS } from "@/lib/jobs/filterValueLabels";

describe("work model as a filter", () => {
  it("maps every value the chip can send to a clause that selects it", () => {
    // The chip's own labels are the source of the values, so a new option cannot be added to the UI without this
    // test asking what it filters on.
    expect(Object.keys(WORK_MODEL_FILTER_LABELS).sort()).toEqual(["hybrid", "onsite", "remote"]);
    expect(workModelClauses("remote")).toEqual(["remote.eq.true"]);
    expect(workModelClauses("hybrid")).toEqual(["remote_scope.eq.hybrid"]);
    expect(workModelClauses("onsite")).toEqual(["remote_scope.eq.onsite"]);
  });

  it("remote alone cannot stand for onsite: the two are different clauses, and onsite is not remote=false", () => {
    expect(workModelClauses("onsite")).not.toEqual(workModelClauses("remote"));
    expect(workModelClauses("onsite")[0]).not.toContain("remote.eq.false");
  });

  it("a multi-pick sends every clause, and anything unrecognised filters nothing rather than everything", () => {
    expect(workModelClauses("remote,onsite")).toEqual(["remote.eq.true", "remote_scope.eq.onsite"]);
    expect(workModelClauses(" REMOTE , hybrid ")).toEqual(["remote.eq.true", "remote_scope.eq.hybrid"]);
    expect(workModelClauses("all")).toEqual([]);
    expect(workModelClauses("")).toEqual([]);
    expect(workModelClauses(null)).toEqual([]);
    expect(workModelClauses("on-site")).toEqual([]);
  });
});
