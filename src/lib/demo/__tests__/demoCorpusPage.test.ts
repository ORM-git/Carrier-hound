import { describe, expect, it, beforeEach } from "vitest";
import {
  DEMO_CORPUS_MAX_PAGES,
  DEMO_CORPUS_PAGE_SIZE,
  DEMO_CORPUS_RATE_LIMIT,
  _resetDemoCorpusPages,
  demoCorpusAnchorClause,
  demoCorpusJobId,
  demoCorpusRungClauses,
  demoCorpusRungs,
  demoCorpusScore,
  nextDemoCorpusRung,
  takeDemoCorpusPage,
  toMaskedCorpusCard,
} from "../demoCorpusPage";
import { DEMO_DUMMY_SCORES } from "../demoScore";

/** A corpus row as the read selects it, identity fields included: the strip is what this file is about. */
const row = {
  id: "5f2b8c1e-1111-4222-8333-444455556666",
  title: "Senior Backend Engineer",
  company: "Monke Labs",
  company_id: "co-1",
  location: "Toronto, ON",
  salary_min: 140000,
  salary_max: 180000,
  salary_text: null,
  currency: "USD",
  salary_period: "year",
  country: "Canada",
  country_code: "CA",
  job_type: "full-time",
  category: "engineering",
  role_category: "software",
  top_keywords: ["typescript", "postgres"],
  remote: true,
  is_remote: true,
  remote_scope: "canada",
  remote_eligibility: "canada",
  experience_years_min: 5,
  experience_years_max: 8,
  description: "You will build things. 5+ years of experience required.",
  apply_url: "https://boards.example.com/jobs/1",
  logo_url: "https://cdn.example.com/logo.png",
  companies: { logo_url: "https://cdn.example.com/logo.png", domain: "monke.example" },
  posted_at: "2026-12-13T10:00:00.000Z",
  first_seen_at: "2026-12-13T11:00:00.000Z",
};

describe("the masked corpus card", () => {
  it("carries the allowed list and nothing else", () => {
    const card = toMaskedCorpusCard(row, { id: "demo-abc", score: 86 });
    // Allowed: title, category, work model, experience, the dummy score.
    expect(card.title).toBe("Senior Backend Engineer");
    expect(card.category).toBe("engineering");
    expect(card.remote).toBe(true);
    expect(card.remoteScope).toBe("canada");
    // Read server-side from the stated pair, which is the field the years filter reads, then the prose is dropped:
    // the label is what the reader sees, the ad's text is not. The pair wins over the description since 25 Dec 2026 -
    // the chip and the filter have to answer the same question about the same row - so this row reads 5-8, not the
    // "5+ years" its body happens to say.
    expect(card.experience).toBe("5-8 yrs");
    expect(card.score).toBe(86);
    // Masked at the same boundary every other surface uses.
    expect(card.comp_masked).toBe(true);
    expect(card.location).toBe("");
    expect(card.salary).toBe("");
    expect(card.salary_display).toBeNull();
    expect(card.salary_original).toBeNull();
  });

  it("withholds the employer and every way back to it", () => {
    const card = toMaskedCorpusCard(row, { id: "demo-abc", score: 86 });
    expect(card.company).toBe("");
    expect(card.company_id).toBeNull();
    expect(card.companyId).toBeNull();
    expect(card.logo).toBeNull();
    expect(card.logoUrl).toBeNull();
    expect(card.companyLogoUrl).toBeNull();
    expect(card.companyDomain).toBeNull();
    expect(card.applyUrl).toBe("");
    expect(card.applyDestination).toBeNull();
    // The description is read server-side for the experience label and then dropped: it is not in the card at all,
    // not even as an empty string a later card might fill.
    expect("description" in card).toBe(false);
    expect(JSON.stringify(card)).not.toContain("You will build things");
    expect(JSON.stringify(card)).not.toContain("Monke Labs");
    expect(JSON.stringify(card)).not.toContain("boards.example.com");
    expect(JSON.stringify(card)).not.toContain("cdn.example.com");
    expect(JSON.stringify(card)).not.toContain("Toronto");
  });

  it("carries no field the allowed list does not name, and the real id nowhere", () => {
    const card = toMaskedCorpusCard(row, { id: "demo-abc", score: 86 });
    expect(card.id).toBe("demo-abc");
    expect(JSON.stringify(card)).not.toContain(row.id);
    // Country, job type, posted date and keywords are not on the allowed list, so they go with the identity fields.
    expect(card.country).toBe("");
    expect(card.type).toBe("");
    expect(card.date).toBe("");
    expect(card.postedAt).toBeUndefined();
    expect(card.top_keywords).toEqual([]);
    expect(card.role_category).toBeNull();
  });

  it("keeps the work model and the experience label on a row that states no years", () => {
    const card = toMaskedCorpusCard({ ...row, experience_years_min: null, experience_years_max: null, description: null }, { id: "demo-x", score: 28 });
    expect(card.experience).toBeNull();
    expect(card.remote).toBe(true);
    const office = toMaskedCorpusCard({ ...row, remote: false, is_remote: false }, { id: "demo-y", score: 28 });
    expect(office.remote).toBe(false);
  });
});

describe("the opaque corpus id", () => {
  it("is not the real id, and is stable for a row and different across rows", async () => {
    const a = await demoCorpusJobId("secret-a", row.id);
    const again = await demoCorpusJobId("secret-a", row.id);
    const other = await demoCorpusJobId("secret-a", "5f2b8c1e-1111-4222-8333-444455556667");
    expect(a).toBe(again);
    expect(a).not.toBe(other);
    expect(a).not.toContain(row.id);
    expect(row.id).not.toContain(a.replace("demo-", ""));
    expect(a.startsWith("demo-")).toBe(true);
  });

  it("changes with the secret, so an id minted by one deployment does not read as another's", async () => {
    expect(await demoCorpusJobId("secret-a", row.id)).not.toBe(await demoCorpusJobId("secret-b", row.id));
  });
});

describe("the relaxation ladder", () => {
  it("is two rungs for a category and one for none", () => {
    // No loose category/title rung: a leading wildcard is a scan no index serves, and this is the one public path to the
    // corpus. Dropping it costs the guest nothing, because "any" is the complement of "strict".
    expect(demoCorpusRungs("engineering")).toEqual(["strict", "any"]);
    expect(demoCorpusRungs("")).toEqual(["any"]);
    expect(demoCorpusRungs(null)).toEqual(["any"]);
  });

  it("walks the rungs in order and stops after the last", () => {
    expect(nextDemoCorpusRung("strict", "engineering")).toBe("any");
    expect(nextDemoCorpusRung("any", "engineering")).toBeNull();
    expect(nextDemoCorpusRung("any", "")).toBeNull();
  });

  it("makes the second rung the rows the first did not serve, and the complement of the FIRST", () => {
    const strict = demoCorpusRungClauses("strict", "engineering");
    const any = demoCorpusRungClauses("any", "engineering");
    // Strict: the catalog's own predicate, nothing excluded.
    expect(strict.positive).toBe("category.in.(software,engineering,engineering-and-software,technology,architecture,dev,developer)");
    expect(strict.exclusions).toEqual([]);
    // Any: the complement of the strict clause (De Morgan, not a .not("or", ...)) - and specifically NOT the complement
    // of the loose match that used to sit between them. That distinction is the whole cut: excluding the loose match
    // would make every row only the loose match serves unreachable, and the walk would still look endless.
    expect(any.positive).toBeNull();
    expect(any.exclusions).toHaveLength(1);
    expect(any.exclusions[0]).toBe("category.not.in.(software,engineering,engineering-and-software,technology,architecture,dev,developer)");
    expect(any.exclusions[0]).not.toContain("ilike");
  });

  it("never leaves a rung un-excluded by accident", () => {
    // A rung that cannot write its complement is reported, so the route can skip it instead of repeating rows.
    for (const rung of ["strict", "any"] as const) {
      expect(demoCorpusRungClauses(rung, "engineering").unprovable).toBe(false);
    }
  });
});

describe("the corpus page position", () => {
  it("anchors below the last row served, in the list's own order", () => {
    expect(demoCorpusAnchorClause(null)).toBeNull();
    expect(demoCorpusAnchorClause({ at: "2026-12-13T10:00:00.000Z", id: row.id })).toBe(
      `posted_at.lt."2026-12-13T10:00:00.000Z",and(posted_at.eq."2026-12-13T10:00:00.000Z",id.lt.${row.id})`
    );
    // Rows with no date are their own terminal segment: a dated anchor never reaches them, so they cannot repeat.
    expect(demoCorpusAnchorClause({ at: null, id: row.id })).toBe(`and(posted_at.is.null,id.lt.${row.id})`);
  });
});

describe("the corpus score", () => {
  it("cycles the ladder, so a long walk never prints one number for everything", () => {
    expect(demoCorpusScore(0)).toBe(DEMO_DUMMY_SCORES[0]);
    expect(demoCorpusScore(DEMO_DUMMY_SCORES.length - 1)).toBe(DEMO_DUMMY_SCORES[DEMO_DUMMY_SCORES.length - 1]);
    // Past the ladder it starts again rather than flattening: the thirtieth card onward would otherwise all read 28.
    expect(demoCorpusScore(DEMO_DUMMY_SCORES.length)).toBe(DEMO_DUMMY_SCORES[0]);
    expect(demoCorpusScore(DEMO_DUMMY_SCORES.length + 3)).toBe(DEMO_DUMMY_SCORES[3]);
    expect(new Set(Array.from({ length: DEMO_CORPUS_PAGE_SIZE }, (_, i) => demoCorpusScore(i))).size).toBe(DEMO_CORPUS_PAGE_SIZE);
    expect(demoCorpusScore(-1)).toBe(DEMO_DUMMY_SCORES[0]);
    expect(demoCorpusScore(Number.NaN)).toBe(DEMO_DUMMY_SCORES[0]);
  });
});

describe("the per-session page cap", () => {
  beforeEach(() => {
    _resetDemoCorpusPages();
  });

  it("pins the per-visitor limit at 200 pages per five minutes, with the session cap as the real bound", () => {
    // 40 was the first number and it was wrong twice over: four presses at 30 rows a page, and an office or campus
    // shares one IP, so a few visitors could turn the demo off for everyone behind them. The loose rung that made 40
    // sensible is gone, so every page is an indexable read; what bounds one walk is the session cap, not this.
    expect(DEMO_CORPUS_RATE_LIMIT).toEqual({ maxRequests: 200, windowSeconds: 300 });
    expect(DEMO_CORPUS_MAX_PAGES).toBe(100);
  });

  it("allows a long walk and refuses the page after the cap", () => {
    for (let i = 1; i <= DEMO_CORPUS_MAX_PAGES; i += 1) {
      expect(takeDemoCorpusPage("session-a").allowed).toBe(true);
    }
    expect(takeDemoCorpusPage("session-a").allowed).toBe(false);
    // Another session starts its own count: the cap bounds a walk, not the demo.
    expect(takeDemoCorpusPage("session-b").allowed).toBe(true);
  });

  it("forgets a session once the token that made it has expired", () => {
    const now = Date.now();
    for (let i = 0; i < DEMO_CORPUS_MAX_PAGES; i += 1) takeDemoCorpusPage("session-c", now);
    expect(takeDemoCorpusPage("session-c", now).allowed).toBe(false);
    expect(DEMO_CORPUS_MAX_PAGES).toBe(100);
    // Fifteen minutes is the token's own lifetime, so a new token is a new walk.
    expect(takeDemoCorpusPage("session-c", now + 16 * 60 * 1000).allowed).toBe(true);
  });
});
