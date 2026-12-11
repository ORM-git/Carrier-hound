import { describe, expect, it } from "vitest";
import { hasConfirmedRemoteData, sortRemoteConfirmedFirst } from "../remoteOrdering";

const confirmedWorldwide = { id: "a", remote: true, remoteScope: "worldwide", location: "Remote" };
const confirmedCountry = { id: "b", remote: true, remoteEligibility: "country_restricted", location: "Remote - India" };
const unknownScope = { id: "c", remote: true, location: "Remote" };
const unknownNoScope = { id: "d", remote: true, location: "" };

describe("remote ordering: confirmed remote data first, unknown after, nothing hidden", () => {
  it("tells confirmed from unknown", () => {
    expect([confirmedWorldwide, confirmedCountry, unknownScope, unknownNoScope].map(hasConfirmedRemoteData)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("a mixed page renders all confirmed first and keeps both", () => {
    const page = [unknownScope, confirmedWorldwide, unknownNoScope, confirmedCountry];
    const ordered = sortRemoteConfirmedFirst(page);
    expect(ordered.map((j) => j.id)).toEqual(["a", "b", "c", "d"]);
    expect(ordered).toHaveLength(page.length);
  });

  it("is stable inside each group, so the ranking above survives", () => {
    const ranked = [unknownScope, { id: "c2", remote: true, location: "Remote" }, confirmedWorldwide, confirmedCountry];
    expect(sortRemoteConfirmedFirst(ranked).map((j) => j.id)).toEqual(["a", "b", "c", "c2"]);
  });

  it("is the same on a repeat of the same search", () => {
    const page = [unknownScope, confirmedWorldwide, confirmedCountry];
    expect(sortRemoteConfirmedFirst(page).map((j) => j.id)).toEqual(sortRemoteConfirmedFirst(page).map((j) => j.id));
    // and applying it to its own output changes nothing
    expect(sortRemoteConfirmedFirst(sortRemoteConfirmedFirst(page)).map((j) => j.id)).toEqual(["a", "b", "c"]);
  });

  it("leaves a list that is already all confirmed untouched", () => {
    const page = [confirmedWorldwide, confirmedCountry];
    expect(sortRemoteConfirmedFirst(page)).toBe(page);
  });
});
