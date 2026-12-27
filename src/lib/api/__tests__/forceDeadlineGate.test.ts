// The forced deadline is an instrument: it exists so a live read can reach the deadline fallback, and it must be
// unreachable in a normal request. Two keys, both required - the env flag and the header - and this pins that either
// one alone does nothing.
import { describe, expect, it } from "vitest";
import { forceDeadlineRequested, SEARCH_DEADLINE_FORCE_ENV, SEARCH_DEADLINE_FORCE_HEADER } from "@/lib/api/responseDeadline";

const req = (headers: Record<string, string> = {}) => new Request("https://x.test/api/jobs/search", { headers });
const envOf = (values: Record<string, string>) => (name: string) => values[name];

describe("forceDeadlineRequested", () => {
  it("is off when neither key is present", () => {
    expect(forceDeadlineRequested(req(), envOf({}))).toBe(false);
  });

  it("the header alone does nothing - a caller cannot force it", () => {
    expect(forceDeadlineRequested(req({ [SEARCH_DEADLINE_FORCE_HEADER]: "1" }), envOf({}))).toBe(false);
  });

  it("the env flag alone does nothing - a normal request is untouched", () => {
    expect(forceDeadlineRequested(req(), envOf({ [SEARCH_DEADLINE_FORCE_ENV]: "true" }))).toBe(false);
  });

  it("takes the value exactly: the flag must be true and the header must be 1", () => {
    const both = envOf({ [SEARCH_DEADLINE_FORCE_ENV]: "true" });
    expect(forceDeadlineRequested(req({ [SEARCH_DEADLINE_FORCE_HEADER]: "1" }), both)).toBe(true);
    expect(forceDeadlineRequested(req({ [SEARCH_DEADLINE_FORCE_HEADER]: "true" }), both)).toBe(false);
    expect(forceDeadlineRequested(req({ [SEARCH_DEADLINE_FORCE_HEADER]: "0" }), both)).toBe(false);
    expect(forceDeadlineRequested(req({ [SEARCH_DEADLINE_FORCE_HEADER]: "1" }), envOf({ [SEARCH_DEADLINE_FORCE_ENV]: "1" }))).toBe(false);
  });

  it("never throws on a missing request or a throwing env reader", () => {
    expect(forceDeadlineRequested(null, envOf({}))).toBe(false);
    expect(forceDeadlineRequested(req({ [SEARCH_DEADLINE_FORCE_HEADER]: "1" }), () => { throw new Error("boom"); })).toBe(false);
  });
});
