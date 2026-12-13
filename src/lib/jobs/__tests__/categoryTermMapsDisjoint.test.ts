// The invariant behind the terms-map defect: a word may not be both a chip's title term and one of its refusals.
//
// It went wrong once already, and not in a way any behaviour test could see: an edit meant for the exclusion map
// matched the fallback map instead, because both carry a `logistics:` key. The chip then had a 24-term OR that
// refused its own terms - green in CI, wrong on the page, and found only by printing the spec during a measurement.
//
// This asserts the property for every chip rather than the counts of one, so it stays true when terms change for
// legitimate reasons. If a chip ever needs a word in both lists on purpose, this failing is the correct outcome:
// that is a decision someone should make explicitly rather than inherit.
import { describe, expect, it } from "vitest";

import { CATEGORY_TITLE_FALLBACK_TERMS, categoryFilterSpec } from "@/lib/jobs/categoryTitleFallback";

const slugs = [
  ...Object.keys(CATEGORY_TITLE_FALLBACK_TERMS),
  // canonical slugs whose terms come from a bridge rather than the fallback map
  "cyber-security",
  "mobile-dev",
];

describe("no chip both matches and refuses the same word", () => {
  for (const slug of slugs) {
    it(slug, () => {
      const spec = categoryFilterSpec(slug, true);
      if (!spec) return;
      const overlap = spec.terms.filter((term) => spec.exclude.includes(term));
      expect(overlap, `${slug} has words in both its terms and its exclusions`).toEqual([]);
    });
  }
});
