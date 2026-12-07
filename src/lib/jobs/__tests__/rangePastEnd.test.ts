import { describe, expect, it } from "vitest";
import { isRangePastEndError } from "../rangePastEnd";

describe("isRangePastEndError", () => {
  it("matches PostgREST past-end range errors", () => {
    expect(isRangePastEndError({ code: "PGRST103", message: "Requested range not satisfiable" })).toBe(true);
    expect(isRangePastEndError({ message: "Requested Range Not Satisfiable" })).toBe(true);
  });
  it("does not match real failures", () => {
    expect(isRangePastEndError({ code: "57014", message: "statement timeout" })).toBe(false);
    expect(isRangePastEndError(null)).toBe(false);
  });
});
