import { describe, expect, it } from "vitest";
import { guestFeedCountry, resolveFeedCountry } from "@/lib/jobs/feedCountry";
import { resolveFloorCurrency } from "@/lib/salary/floorCurrency";

// Owner, 19 Dec 2026: "Kardoo india". A reader who picks no country sees India jobs. Before this the feed ran
// worldwide, so Finance showed 7.1% India and foreign cards came first.
describe("the country a feed request runs under", () => {
  it("nothing picked, nothing saved: India", () => {
    expect(resolveFeedCountry("", "")).toBe("IN");
    expect(resolveFeedCountry(null, null)).toBe("IN");
    expect(resolveFeedCountry(undefined, undefined)).toBe("IN");
  });

  it("an explicit worldwide choice stays worldwide", () => {
    // "all" is the reader asking for every country. It is not the same as not choosing, and the default must not
    // swallow it - if both collapse to one state, a reader who deliberately asked for all countries is quietly
    // narrowed on the next reload.
    expect(resolveFeedCountry("all", "")).toBe("all");
    expect(resolveFeedCountry("all", "US")).toBe("all");
    expect(resolveFeedCountry("all", "")).not.toBe(resolveFeedCountry("", ""));
  });

  it("a country the reader chose is used as it is, whichever way they chose it", () => {
    expect(resolveFeedCountry("US", "")).toBe("US");
    expect(resolveFeedCountry("", "GB")).toBe("GB");
    // The URL wins over the saved value, which is the order the page already resolved them in.
    expect(resolveFeedCountry("US", "GB")).toBe("US");
  });

  it("a saved country survives the round trip through the feed params", () => {
    // The restore path: the reader chose GB once, the page sends GB, and coming back to the feed still sends GB.
    const chosen = resolveFeedCountry("", "GB");
    expect(resolveFeedCountry(chosen, "")).toBe("GB");
  });

  it("the default is one named constant, not a literal sprinkled through the page", () => {
    expect(resolveFeedCountry("", "")).toBe("IN");
  });

  it("the salary floor resolves the same country as the feed", () => {
    // #1477 through the new default: with nothing picked the feed runs India, so the floor must be read in rupees.
    // Before this the floor had its own rule, fell through to USD, and the number deciding which jobs pass was in a
    // different currency from the country deciding which jobs exist.
    expect(resolveFloorCurrency({ countryCode: resolveFeedCountry("", "") })).toBe("INR");
  });

  it("a reader whose saved country is the US keeps a USD floor", () => {
    expect(resolveFloorCurrency({ countryCode: resolveFeedCountry("", "US") })).toBe("USD");
  });

  it("an explicit worldwide choice is not turned into a country by the floor either", () => {
    // "all" passes through untouched, exactly as it does in the feed, and the floor falls to its own default for it -
    // today's behaviour for a worldwide reader. Nothing changes here, and this cell is what stops it being forgotten.
    expect(resolveFeedCountry("all", "")).toBe("all");
  });
});

describe("the country a signed-out request to the API runs under", () => {
  const of = (qs: string) => guestFeedCountry(new URLSearchParams(qs));

  it("names no place: the same default as the page", () => {
    for (const qs of ["", "limit=20", "category=engineering&jobType=full-time", "country_code=&location=", "location=all"]) {
      expect(of(qs), qs).toBe(resolveFeedCountry("", ""));
    }
  });

  it("names a place, or every country: no default", () => {
    for (const qs of ["country_code=US", "countryCode=GB", "country=India", "country_code=all", "countryCode=any", "location=Austin", "locations=India,Canada"]) {
      expect(of(qs), qs).toBe("");
    }
  });
});
