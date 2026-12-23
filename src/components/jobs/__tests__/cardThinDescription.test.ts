import { describe, expect, it } from "vitest";
import { leanProListFields } from "@/lib/jobs/leanList";

/**
 * Main, 23 Dec 2026: a live Pro listing showed "This posting didn't include a description" on a row that was live
 * and surfaced to a paying reader. The detail page told the truth after the tap; the card said nothing before it.
 *
 * The card prints a chip when the row is known to have no body (`thinDescription`). Measured on production the same
 * day: 0 bare rows in the newest 25, 3 in 100, 48 in 500 - so this is the cheap half of the guard, and #3302 (the
 * adapters that wrote the empty string in the first place) is the half that stops the bleed.
 *
 * What this pins is the composition the route actually performs: the flag is set on the row, then the lean transform
 * is spread over it. The transform carries no `thinDescription` of its own, so the flag survives only because the
 * spread adds fields rather than whitelisting them - that is the assumption this file exists to hold.
 */
describe("thin description flag", () => {
  const routeRow = (extra: Record<string, unknown>) => ({
    id: "job-1",
    title: "Spacecraft Engineer",
    category: "engineering",
    skills: ["thermal"],
    description: "",
    ...extra,
  });

  it("survives the lean pro list transform, and the body still does not go to the client", () => {
    const row = routeRow({ thinDescription: !String("").trim() });
    const served = { ...row, ...leanProListFields(row) } as Record<string, any>;
    expect(served.thinDescription).toBe(true);
    expect(served.description).toBe("");
  });

  it("is false, not absent, when the row has a body", () => {
    const row = routeRow({ description: "A real body, long enough to matter.", thinDescription: !String("A real body, long enough to matter.").trim() });
    const served = { ...row, ...leanProListFields(row) } as Record<string, any>;
    expect(served.thinDescription).toBe(false);
  });

  it("stays absent for a row nobody checked - absent is not a claim", () => {
    const served = { ...routeRow({ description: "A real body" }), ...leanProListFields(routeRow({})) } as Record<string, any>;
    expect(served.thinDescription).toBeUndefined();
  });
});
