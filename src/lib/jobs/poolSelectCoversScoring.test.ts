import { describe, expect, it } from "vitest";
import {
  POOL_BASE_COLUMNS,
  poolSelectColumns,
  type PoolSelectOptions,
} from "@/lib/jobs/poolSelect";
import { rankJobsByRecommendation } from "@/lib/jobs/recommendations";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";
import { scoreInputRevision } from "@/lib/matcher/scoring";

/**
 * The pool is the most expensive read on the feed: 500 rows, 321,411 characters of JSON, ~1,600 ms on a live miss
 * (measured 20 Dec) against a query that executes in 44-115 ms. Every column in the select is paid for on every miss,
 * and every column the ranking path reads has to be in it or the score silently reads undefined. Those two pull in
 * opposite directions, so this test pins them together: it records the row fields the ranking path actually reads and
 * fails if one of them is not selected, and it pins the conditional columns so a trim cannot quietly take the text a
 * resume score needs.
 *
 * It fails in both directions on purpose - a column removed from the select, and a new field read by the scoring path.
 */

const row: Record<string, unknown> = {
  id: "11111111-1111-1111-1111-111111111111",
  title: "Senior Backend Engineer",
  company: "Acme",
  company_id: "22222222-2222-2222-2222-222222222222",
  location: "Denver, CO",
  remote: false,
  remote_scope: "us",
  remote_eligibility: "us",
  job_type: "full_time",
  salary_text: "$120,000 - $150,000",
  salary_min: 120000,
  salary_max: 150000,
  salary_period: "year",
  currency: "USD",
  first_seen_at: "2026-12-18T00:00:00Z",
  posted_at: "2026-12-19T00:00:00Z",
  created_at: "2026-12-18T00:00:00Z",
  category: "engineering",
  country: "United States",
  country_code: "US",
  description: "We build distributed systems in Go and Postgres.",
  skills: ["Go", "Postgres", "Kubernetes"],
  scoring_inputs: null,
  verified: true,
};

const answers = {
  roles: ["Backend Engineer"],
  experienceLevel: "senior",
  remotePreference: "any",
  locations: ["Denver"],
  employmentTypes: ["full_time"],
  categories: ["engineering"],
  minSalary: 100000,
  salaryCurrency: "USD",
  preferredSkills: ["Go", "Postgres"],
  resumeProfile: {
    preferredRoles: ["Backend Engineer"],
    jobTitles: ["Senior Backend Engineer"],
    skills: ["Go", "Postgres"],
    yearsExperience: 8,
  },
} as never;

/** Every row field the scoring path touches, recorded by proxying the row it is given. */
function scoringReads(): string[] {
  const seen = new Set<string>();
  const proxied = new Proxy(row, {
    get(target, key, receiver) {
      if (typeof key === "string") seen.add(key);
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      if (typeof key === "string") seen.add(key);
      return Reflect.has(target, key);
    },
  });
  const now = Date.UTC(2026, 11, 20);
  rankJobsByRecommendation([proxied as never], answers, now);
  sharedDisplayScore(proxied as never, answers, true, now);
  sharedDisplayScore(proxied as never, answers, false, now);
  scoreInputRevision(proxied as never, true, now, answers);
  return [...seen].sort();
}

const variants: Record<string, PoolSelectOptions> = {
  freeNoResume: {
    hasServiceKey: true,
    hasResume: false,
    leanScoringInputsOn: false,
    isPro: false,
    hasPreferredSkills: false,
    needsSkillsForExclusion: false,
  },
  freeResumeFullText: {
    hasServiceKey: true,
    hasResume: true,
    leanScoringInputsOn: false,
    isPro: false,
    hasPreferredSkills: false,
    needsSkillsForExclusion: false,
  },
  freeResumeLean: {
    hasServiceKey: true,
    hasResume: true,
    leanScoringInputsOn: true,
    isPro: false,
    hasPreferredSkills: false,
    needsSkillsForExclusion: false,
  },
  proNoResume: {
    hasServiceKey: true,
    hasResume: false,
    leanScoringInputsOn: false,
    isPro: true,
    hasPreferredSkills: true,
    needsSkillsForExclusion: false,
  },
  exclusionOnly: {
    hasServiceKey: true,
    hasResume: false,
    leanScoringInputsOn: false,
    isPro: false,
    hasPreferredSkills: false,
    needsSkillsForExclusion: true,
  },
  publicTable: {
    hasServiceKey: false,
    hasResume: false,
    leanScoringInputsOn: false,
    isPro: false,
    hasPreferredSkills: false,
    needsSkillsForExclusion: false,
  },
};

const columnsOf = (options: PoolSelectOptions): string[] =>
  poolSelectColumns(options)
    .split(",")
    .map((column) => column.trim())
    .filter(Boolean);

describe("the recommended pool's select list", () => {
  it("selects every row field the ranking path reads", () => {
    const selected = new Set(Object.values(variants).flatMap(columnsOf));
    // Not a pool column: the card's `directSource` falls back to true when the row has no `verified`, which is what
    // every card has shipped. Selecting it would change the payload, so it stays out and the read stays a default.
    const deliberatelyNotSelected = new Set(["verified"]);
    // Not columns at all: the route builds these three onto the row from `scoring_inputs`, and the revision reads them
    // there (row 344). The cell below proves the column they come from is selected.
    const builtFromScoringInputs = new Set(["lean", "evidencedSkills", "requiredYearsMin"]);

    const missing = scoringReads().filter(
      (field) => !selected.has(field) && !deliberatelyNotSelected.has(field) && !builtFromScoringInputs.has(field)
    );

    expect(missing).toEqual([]);
  });

  it("selects scoring_inputs wherever the stored-inputs read is on, so the fields built from it have a source", () => {
    expect(columnsOf(variants.freeResumeLean)).toContain("scoring_inputs");
  });

  it("carries the years pair on the NO-service-key read, which is the Free feed's own select", () => {
    // Live, 25 Dec 2026, build 6f00a4629622: 70 Free cards, 70 years chips, every one "0+ years", and the payload
    // carried no `experience` key at all. #3607 put the pair on service.ts's PUBLIC_SELECT_COLUMNS - the SEARCH route's
    // Free read - and this constant, the one /api/jobs/recommended's Free pool selects with, was left without it. Two
    // constants, one fixed: this cell pins the one a Free reader's request actually goes through, so the next change
    // to the pair cannot land on the other one and call it done.
    for (const [name, options] of Object.entries(variants)) {
      if (options.hasServiceKey) continue;
      expect(columnsOf(options), name).toEqual(expect.arrayContaining(["experience_years_min", "experience_years_max"]));
    }
  });

  it("carries the base columns for every service-key reader", () => {
    for (const [name, options] of Object.entries(variants)) {
      if (!options.hasServiceKey) continue;
      expect(columnsOf(options), name).toEqual(expect.arrayContaining(POOL_BASE_COLUMNS));
    }
  });

  it("carries the description for a resume score, and the derived inputs instead when lean ingest is on", () => {
    const fullText = columnsOf(variants.freeResumeFullText);
    expect(fullText).toEqual(expect.arrayContaining(["description", "skills"]));

    const lean = columnsOf(variants.freeResumeLean);
    expect(lean).toEqual(expect.arrayContaining(["scoring_inputs", "skills"]));
    // The point of the lean flag is not carrying the text: if it ever rides along the flag buys nothing.
    expect(lean).not.toContain("description");
  });

  it("carries skills whenever something filters on them", () => {
    expect(columnsOf(variants.exclusionOnly)).toContain("skills");
    expect(columnsOf(variants.proNoResume)).toContain("skills");
    expect(columnsOf(variants.freeNoResume)).not.toContain("skills");
  });

  it("asks the public table for nothing it does not have", () => {
    const publicColumns = columnsOf(variants.publicTable);
    for (const absent of ["description", "skills", "company", "company_id", "salary_min"]) {
      expect(publicColumns).not.toContain(absent);
    }
    // The date fallbacks the unscored ordering reads are still there.
    expect(publicColumns).toEqual(
      expect.arrayContaining(["id", "posted_at", "created_at", "first_seen_at"])
    );
  });
});
