import { describe, expect, it } from "vitest";
import { metadata } from "../layout";

/* 30 Dec 2026: the description is user-visible (the search result) and nothing pinned it, so it could have gone back
   to "one-time prepaid plans" without a red. It names the three plans now, and this asserts what it says rather than
   only what it does not, so a future rewrite has to change the cell deliberately. */
describe("/pricing metadata", () => {
  it("names the three plans in the description and in the OpenGraph description", () => {
    const description = String(metadata.description);
    expect(description).toContain("Weekly, Monthly and Quarterly plans for full access");
    expect(description).not.toContain("one-time prepaid");

    const openGraph = metadata.openGraph as { description?: string } | undefined;
    expect(String(openGraph?.description)).toContain("Weekly, Monthly and Quarterly plans for full access");
    expect(String(openGraph?.description)).not.toContain("one-time prepaid");
  });
});
