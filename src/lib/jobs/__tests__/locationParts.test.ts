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


describe("a city reads the same way on every card", () => {
  // Row 89, found live at 390: Bengaluru on one card and bangalore on the next, from two sources. The card's city
  // comes from cityLabel, so this is where the display form is decided - and the rule is conservative on purpose,
  // because a display fix must not become a data rewrite or a naming decision.
  it("title-cases what sources send, and leaves a city that is already right", () => {
    expect(cityLabel("bangalore")).toBe("Bangalore");
    expect(cityLabel("BENGALURU")).toBe("Bengaluru");
    expect(cityLabel("Bengaluru")).toBe("Bengaluru");
    expect(cityLabel("new delhi")).toBe("New Delhi");
    expect(cityLabel("PUNE, India")).toBe("Pune");
  });

  it("does not turn Remote into remote, or mangle casing that means something", () => {
    expect(cityLabel("Remote")).toBe("Remote");
    expect(cityLabel("remote")).toBe("Remote");
    // Interior capitals and short acronyms are deliberate: re-casing them would be the same bug in the other direction.
    expect(cityLabel("McAllen")).toBe("McAllen");
    expect(cityLabel("US")).toBe("US");
    expect(cityLabel("St. Louis")).toBe("St. Louis");
    // A word carrying a digit or an ampersand is left alone: without this rule "A&M" becomes "A&m" and "3M" becomes "3m".
    expect(cityLabel("Texas A&M, United States")).toBe("Texas A&M");
    expect(cityLabel("3M")).toBe("3M");
  });

  it("still falls back to the country when the row has no place", () => {
    expect(cityLabel(null, "india")).toBe("India");
  });
});
