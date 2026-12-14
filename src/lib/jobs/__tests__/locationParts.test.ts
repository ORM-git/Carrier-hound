import { describe, expect, it } from "vitest";
import { cityLabel, locationSummary } from "../locationParts";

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

describe("cityLabel", () => {
  it("prints the city, not the whole postal line", () => {
    expect(cityLabel("Ahmedabad, Gujarat, India", "India")).toBe("Ahmedabad");
    expect(cityLabel("Bengaluru, Karnataka, India", "India")).toBe("Bengaluru");
    expect(cityLabel("London", "United Kingdom")).toBe("London");
  });

  it("never goes blank when the row lists no city", () => {
    // The row states a state first: the first place it states is what the chip shows.
    expect(cityLabel("Karnataka, India", "India")).toBe("Karnataka");
    // No place at all: the country the row carries.
    expect(cityLabel("", "India")).toBe("India");
    expect(cityLabel(null, "India")).toBe("India");
    // Nothing at all: empty, so the caller keeps its own "Unlisted" rather than a blank chip.
    expect(cityLabel("", "")).toBe("");
    expect(cityLabel(null, null)).toBe("");
  });

  it("takes the first place of a multi-place row", () => {
    expect(cityLabel("New York, NY; Austin, TX", "United States")).toBe("New York");
    expect(cityLabel("London | Manchester", "United Kingdom")).toBe("London");
  });
});
