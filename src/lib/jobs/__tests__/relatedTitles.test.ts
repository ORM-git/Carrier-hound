import { describe, it, expect } from "vitest";
import { relatedTitlePatterns, titleTokenPatterns, titleOrClause, MAX_RELATED_PATTERNS, RELATED_TITLES_VERSION } from "../relatedTitles";

describe("relatedTitles", () => {
  it("is versioned", () => expect(RELATED_TITLES_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/));
  it("field engineer relates to field service, site and service engineer", () => {
    const r = relatedTitlePatterns("Field Engineer");
    expect(r).toEqual(expect.arrayContaining(["field service engineer", "service engineer", "site engineer"]));
    expect(r).not.toContain("field engineer");
  });
  it("covers non-tech roles", () => {
    expect(relatedTitlePatterns("Meetings and Events Specialist")).toEqual(expect.arrayContaining(["event coordinator", "event manager"]));
    expect(relatedTitlePatterns("nurse")).toEqual(expect.arrayContaining(["registered nurse"]));
    expect(relatedTitlePatterns("waiter")).toEqual(expect.arrayContaining(["server"]));
    expect(relatedTitlePatterns("sales executive")).toEqual(expect.arrayContaining(["account executive"]));
  });
  it("photographer relates to photo editor, videographer and photography", () => {
    expect(relatedTitlePatterns("photographer")).toEqual(expect.arrayContaining(["photo editor", "videographer", "photography", "news photographer"]));
    expect(relatedTitlePatterns("photo editor")).toEqual(expect.arrayContaining(["photographer"]));
  });
  it("is bounded and deterministic", () => {
    for (const q of ["software engineer", "sales associate", "project engineer", "site engineer", "event coordinator"]) {
      const a = relatedTitlePatterns(q);
      expect(a.length).toBeLessThanOrEqual(MAX_RELATED_PATTERNS);
      expect(relatedTitlePatterns(q)).toEqual(a);
    }
  });
  it("token overlap keeps a specific token and never a generic one alone", () => {
    expect(relatedTitlePatterns("blockchain engineer")).toEqual(["blockchain"]);
    expect(relatedTitlePatterns("engineer")).toEqual([]);
    expect(relatedTitlePatterns("manager")).toEqual([]);
  });
  it("patterns are safe for a PostgREST or() filter", () => {
    const clause = titleOrClause(["a,b", "c(d)", "e%f", 'g"h']) || "";
    expect(clause).toBe("title.ilike.%ab%,title.ilike.%cd%,title.ilike.%ef%,title.ilike.%gh%");
    expect(titleOrClause([])).toBeNull();
  });
  it("stage C tokens skip stopwords and prefer specific words", () => {
    expect(titleTokenPatterns("senior field engineer jobs")).toEqual(["field"]);
    expect(titleTokenPatterns("engineer")).toEqual(["engineer"]);
    expect(titleTokenPatterns("")).toEqual([]);
  });
});
