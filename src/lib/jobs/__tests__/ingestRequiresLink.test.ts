// Owner report, 12 Dec: one role showed five times in the feed. All five rows had no apply_url, no location and no
// salary - a re-ingest of an empty record. Ingest now refuses a job with no link to the posting.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { hasLinkablePosting } from "../../../../scripts/utils/sanitizer";

const ingest = readFileSync("scripts/ingest.ts", "utf8");

describe("a job needs a link to the posting", () => {
  it("accepts an apply_url", () => {
    expect(hasLinkablePosting({ apply_url: "https://boards.example.invalid/1" })).toBe(true);
  });
  it("accepts a source_url when there is no apply_url", () => {
    expect(hasLinkablePosting({ source_url: "https://boards.example.invalid/2" })).toBe(true);
  });
  it("refuses the bare shape the five duplicate rows had", () => {
    expect(hasLinkablePosting({ apply_url: null, source_url: null })).toBe(false);
    expect(hasLinkablePosting({})).toBe(false);
  });
  it("does not accept whitespace as a link", () => {
    expect(hasLinkablePosting({ apply_url: "   ", source_url: "\t" })).toBe(false);
  });

  it("the ingest loop refuses the row before it can reach the payload", () => {
    // The helper is only worth anything if the pipeline calls it; this pins the call site.
    expect(ingest).toContain("if (!hasLinkablePosting(job)) {");
  });
});
