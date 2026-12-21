import { describe, it, expect } from "vitest";
import { savedControlDisplay } from "../savedControlDisplay";

const base = (o: Record<string, unknown>) => o as never;

describe("savedControlDisplay", () => {
  it("keeps every multi-valued choice", () => {
    const d = savedControlDisplay(base({ employmentTypes: ["full-time", "contract", "part-time"], workModels: ["remote", "hybrid"], countryCode: "in" }));
    expect(d.jobType).toBe("full-time,contract,part-time");
    expect(d.workModel!.split(",").sort()).toEqual(["hybrid", "remote"]);
    expect(d.countryCode).toBe("IN");
  });
  it("falls back to the legacy single remote preference", () => {
    expect(savedControlDisplay(base({ remotePreference: "remote" })).workModel).toBe("remote");
  });
  it("shows nothing for any/empty/unknown values and never invents roles or skills", () => {
    const d = savedControlDisplay(base({ remotePreference: "any", employmentTypes: ["weird"], countryCode: "ZZ", roles: ["Data Analyst"], skills: ["sql"] }));
    expect(d).toEqual({});
    expect(savedControlDisplay(null)).toEqual({});
  });
});

// The saved date-posted window filters the request even when the bar reads "Any time" (service.ts:753 takes the
// stricter of the two), so it has to be named wherever the other saved filters are named. These cells red if the
// window stops being disclosed, or if a saved "any"/unknown value starts inventing one.
describe("the saved date-posted window is disclosed (row 120 class)", () => {
  it("surfaces the window the request would apply", () => {
    expect(savedControlDisplay(base({ datePosted: "3d" })).datePosted).toBe("3d");
    expect(savedControlDisplay(base({ datePosted: "Past week" })).datePosted).toBe("7d");
  });
  it("stays silent for any/all/unknown, which add no filter", () => {
    expect(savedControlDisplay(base({ datePosted: "any" })).datePosted).toBeUndefined();
    expect(savedControlDisplay(base({ datePosted: "all" })).datePosted).toBeUndefined();
    expect(savedControlDisplay(base({ datePosted: "" })).datePosted).toBeUndefined();
  });
});
