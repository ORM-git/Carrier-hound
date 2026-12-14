import { describe, expect, it } from "vitest";
import { locationSummary } from "../locationParts";

describe("locationSummary", () => {
  it("a single place never grows a count", () => {
    expect(locationSummary("Ahmedabad, India")).toEqual({ primary: "Ahmedabad, India", extra: 0, all: ["Ahmedabad, India"] });
    expect(locationSummary("Remote")).toEqual({ primary: "Remote", extra: 0, all: ["Remote"] });
    expect(locationSummary("")).toEqual({ primary: "", extra: 0, all: [] });
    expect(locationSummary(null)).toEqual({ primary: "", extra: 0, all: [] });
  });

  it("semicolon and pipe lists become the first place plus the rest", () => {
    expect(locationSummary("New York, NY; Austin, TX")).toEqual({
      primary: "New York, NY",
      extra: 1,
      all: ["New York, NY", "Austin, TX"],
    });
    expect(locationSummary("London | Manchester | Leeds").extra).toBe(2);
  });

  it("repeats of the same place are not extra places", () => {
    expect(locationSummary("London; London").extra).toBe(0);
  });
});
