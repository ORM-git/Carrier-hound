import { describe, expect, it } from "vitest";
import { FEED_NO_COUNT_DEFAULT, __setFeedNoCountForTests, feedNoCountEnabled } from "../feedNoCount";

// The suites force the flag with the test override, so nothing else pins the code default. That one line is what
// stops the count (the 503), so flipping it back to false must fail a test.
describe("FEED_NO_COUNT code default", () => {
  it("is on, and with no override feedNoCountEnabled() follows it", () => {
    __setFeedNoCountForTests(null);
    expect(FEED_NO_COUNT_DEFAULT).toBe(true);
    expect(feedNoCountEnabled()).toBe(true);
  });
});
