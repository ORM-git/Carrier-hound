// The feed's visible key decides whether a re-attempt may take the rows off screen. It has to be built from
// the fields that decide which rows come back, and nothing else, or a preference the reader cannot see clears
// the feed for a query that did not change (11 Dec: salaryCurrency USD with no salary filter, Pro account).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FEED_MEMBERSHIP_FIELDS, visibleFeedKey, type FeedKeyFields } from "../feedVisibleKey";

const BASE: FeedKeyFields = {
  tab: "recommended",
  category: "",
  search: "",
  remoteOnly: false,
  location: "",
  level: "",
  jobType: "",
  countryCode: "IN",
  workModel: "",
  datePosted: "",
  experience: "",
  salaryMin: "",
  salaryCurrency: null,
  sourceType: "",
  company: "",
  excludedTitles: [],
  includedCompanies: [],
  excludedCompanies: [],
  requiredYears: { mode: "inherit" },
  sortBy: "match",
  savedFeedScope: null,
};

describe("the visible feed key", () => {
  it("ignores a currency change when no salary threshold is set", () => {
    expect(visibleFeedKey({ ...BASE, salaryCurrency: "USD" })).toBe(visibleFeedKey(BASE));
  });

  it("moves when the currency changes alongside a salary threshold", () => {
    const inr = visibleFeedKey({ ...BASE, salaryMin: "50000", salaryCurrency: "INR" });
    const usd = visibleFeedKey({ ...BASE, salaryMin: "50000", salaryCurrency: "USD" });
    expect(inr).not.toBe(usd);
  });

  it("ignores the version markers and the retry counter, so a late landing cannot clear the rows", () => {
    const withMarkers = visibleFeedKey({
      ...BASE,
      retryNonce: 3,
      preferencesUpdated: "2026-12-11T00:00:00.000Z",
      candidateUpdated: "2026-12-11T00:00:00.000Z",
    });
    expect(withMarkers).toBe(visibleFeedKey(BASE));
  });

  it("ignores anything that is not a membership field, including the billing answer", () => {
    expect(visibleFeedKey({ ...BASE, isPro: true })).toBe(visibleFeedKey({ ...BASE, isPro: false }));
    expect(visibleFeedKey({ ...BASE, isProDefinitive: true })).toBe(visibleFeedKey(BASE));
  });

  it("moves for every field that decides which rows come back", () => {
    const changes: FeedKeyFields[] = [
      { tab: "saved" },
      { category: "engineering" },
      { jobFunctionCategory: "Sales" },
      { jobFunctionSection: "Inside Sales" },
      { jobFunctionPill: "Account Executive, SMB" },
      { search: "engineer" },
      { remoteOnly: true },
      { location: "Bengaluru" },
      { level: "senior" },
      { jobType: "full-time" },
      { countryCode: "US" },
      { workModel: "remote" },
      { datePosted: "7d" },
      { experience: "5" },
      { salaryMin: "50000" },
      { salaryMin: "50000", salaryCurrency: "USD" },
      { sourceType: "direct" },
      { company: "Acme" },
      { excludedTitles: ["Sales"] },
      { includedCompanies: ["Acme"] },
      { excludedCompanies: ["Umbrella"] },
      { requiredYears: { mode: "explicit", min: 2, max: 6 } },
      { sortBy: "newest" },
      { savedFeedScope: { excludedSkills: ["PHP"] } },
    ];
    const base = visibleFeedKey(BASE);
    for (const change of changes) {
      const key = visibleFeedKey({ ...BASE, ...change });
      expect(key, `fields ${Object.keys(change).join("+")} must move the key`).not.toBe(base);
    }
    // The list above has to cover the allowlist: a membership field with no case here would be untested.
    const covered = Array.from(new Set(changes.flatMap((c) => Object.keys(c)))).sort();
    expect(covered).toEqual(Array.from(FEED_MEMBERSHIP_FIELDS).sort());
  });

  it("treats an absent field as null rather than dropping it, so two shapes cannot collide", () => {
    const { company: _company, ...withoutCompany } = BASE;
    expect(visibleFeedKey(withoutCompany)).toBe(visibleFeedKey({ ...BASE, company: null }));
    expect(visibleFeedKey(withoutCompany)).not.toBe(visibleFeedKey({ ...BASE, company: "Acme" }));
  });
});

// The rule above only protects the feed if the page actually derives its visible key from it. This case is the
// red-before-green half: on the old code the page built the key by JSON.stringify-ing every query field except
// the retry counter and the two version markers, so a currency with no salary filter cleared the rows.
describe("the jobs page derives its visible key from the membership rule", () => {
  it("uses visibleFeedKey and no longer spreads the whole field set into the key", () => {
    const source = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../app/jobs/page.tsx"), "utf8");
    // The page calls the key builder, and what it hands over is queryFields with exactly three membership
    // values replaced by their resolved form. Assert both halves rather than the old one-line shape: the
    // builder must still be called, and the call must still be a named field set and not a spread of
    // everything the page holds - that spread is the regression this guard exists for.
    expect(source).toContain("const visibleKey = visibleFeedKey({");
    expect(source).toContain("...queryFields,");
    const call = source.slice(source.indexOf("const visibleKey = visibleFeedKey({"));
    const callBody = call.slice(0, call.indexOf("});"));
    expect(callBody).toContain("countryCode: requestIdentity.country");
    expect(callBody).toContain("jobType: requestIdentity.jobTypes");
    expect(callBody).toContain("workModel: requestIdentity.workModel");
    // Nothing else may ride along: the only entries allowed are the spread of queryFields and those three.
    const entries = callBody
      .split("\n")
      .map((l) => l.trim().replace(/,$/, ""))
      .filter((l) => l && !l.startsWith("const visibleKey") && l !== "});");
    for (const entry of entries) {
      expect(
        entry === "...queryFields," || entry === "...queryFields" ||
        /^(countryCode|jobType|workModel): requestIdentity\.(country|jobTypes|workModel)$/.test(entry),
        `unexpected entry in the visible key: ${entry}`
      ).toBe(true);
    }
    // The saved preferences the service folds into the request are membership inputs too: a preference sheet
    // save must clear the rows, so the scope the page hands the key has to be built from all of them.
    expect(source).toContain("const savedFeedScope = savedFeedConstraintsEnforced()");
    for (const field of ["experienceLevel", "datePosted", "excludedTitles", "includedCompanies", "excludedCompanies", "excludedSkills", "preferredIndustries", "excludedIndustries", "preferenceExclusions"]) {
      expect(source, `savedFeedScope must carry preferences.${field}`).toContain(`preferences?.${field} ?? null`);
    }
    expect(source).not.toMatch(/\.\.\.visibleFields\s*\}/);
    expect(source).not.toContain("const visibleKey = JSON.stringify(visibleFields);");
  });
});
