// Row 10, measured live: the "Early applicant" pill appeared on 43 of 75 cards, including postings the same card called
// 15 and 23 days old. The pill measured the employer's posted_at, which the greenhouse adapter re-writes on every
// re-crawl, while the age label beside it measures first_seen_at (owner decision 9 Dec: the card never dates a job by
// the employer's posting time). Two clocks on one card, so the card contradicted itself.
//
// These pin the pill to the label's clock, and keep the old rule for a caller that has no arrival time.
import { describe, it, expect } from "vitest";
import { isEarlyApplicant } from "@/lib/jobs/service";

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

describe("the Early applicant pill reads the card's own clock", () => {
  it("does not badge a re-dated row: an old arrival with a fresh posted_at", () => {
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(20 * 24), postedAt: hoursAgo(1) })).toBe(false);
  });

  it("badges a genuinely new arrival: a fresh first_seen_at with an old posted_at", () => {
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(2), postedAt: hoursAgo(20 * 24) })).toBe(true);
  });

  it("keeps the old rule for a caller with no arrival time", () => {
    expect(isEarlyApplicant({ postedAt: hoursAgo(1) })).toBe(true);
    expect(isEarlyApplicant({ postedAt: hoursAgo(30) })).toBe(false);
  });
});
