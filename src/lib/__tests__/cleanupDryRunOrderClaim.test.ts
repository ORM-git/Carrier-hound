import { describe, expect, it } from "vitest";
import { dryRunCandidateOrderPhrase } from "../../../scripts/cleanup";

/**
 * What a dry run is allowed to say about the order it read.
 *
 * 23 Dec 2026: the line named `(last_seen_at, id)` as a literal, so it printed the new order even when the function in
 * the database was still returning the old one. It was then read as proof that a migration had been applied. The
 * fallback query path builds its own ORDER BY and may say so; the RPC path cannot see the function's order and must
 * not claim one.
 */
describe("the dry run's description of its own order", () => {
  it("names the order on the path that sets it", () => {
    expect(dryRunCandidateOrderPhrase("query")).toBe("in (last_seen_at, id) order");
  });

  it("names no order on the path that cannot see one", () => {
    const phrase = dryRunCandidateOrderPhrase("function");
    expect(phrase).not.toContain("last_seen_at");
    expect(phrase).not.toContain("posted_at");
    expect(phrase).not.toContain("order,");
    // It still says what the rows came from, so the line is not silent about the read.
    expect(phrase).toContain("job_expiry_candidates");
  });
});
