import { describe, expect, it } from "vitest";
import { cardApplyArrival } from "@/lib/jobs/cardApplyArrival";

/**
 * The card leaves `from=card_apply` in the query chain, and the arrival reads it (main, 28 Dec 2026). Setup now comes
 * before payment, so a blocked card Apply can land on /onboarding or on /pricing and the card cannot tell which; only
 * these two arrivals can. The chain is what carries the fact across the middleware's redirect, so the nesting cases
 * below are the ones that matter.
 */
describe("cardApplyArrival", () => {
  it("is null for an arrival that did not come from a card", () => {
    expect(cardApplyArrival("")).toBeNull();
    expect(cardApplyArrival("?next=%2Fjobs%3Fid%3Dabc")).toBeNull();
    expect(cardApplyArrival("?offer=40&surface=choice")).toBeNull();
  });

  it("reads a direct arrival at the plans page, with the job", () => {
    // The card's own push: /pricing?next=/jobs?id=<job>&from=card_apply
    expect(cardApplyArrival("?next=%2Fjobs%3Fid%3Dabc-123&from=card_apply")).toEqual({
      from: "card_apply",
      jobId: "abc-123",
    });
  });

  it("reads the same tap after the setup redirect nested the plans page inside next", () => {
    // /onboarding?next=<the whole pricing path>, which is what middleware sends a setup-incomplete reader.
    const onboarding =
      "?next=" +
      encodeURIComponent("/pricing?next=" + encodeURIComponent("/jobs?id=abc-123") + "&from=card_apply");
    expect(cardApplyArrival(onboarding)).toEqual({ from: "card_apply", jobId: "abc-123" });
  });

  it("only trusts the exact marker value", () => {
    expect(cardApplyArrival("?next=%2Fjobs%3Fid%3Dabc&from=pricing_page")).toBeNull();
    expect(cardApplyArrival("?next=%2Fjobs%3Fid%3Dabc&from=")).toBeNull();
  });

  it("reports the tap even when the chain has lost the job, rather than dropping the arrival", () => {
    // A lost job id must not turn a card arrival into an anonymous one: the arrival is the fact, the id is detail.
    expect(cardApplyArrival("?from=card_apply")).toEqual({ from: "card_apply", jobId: null });
  });
});
