// The pool pre-filter used to be one leading-wildcard ILIKE arm per term. A single "Backend Engineer" role
// produces 53 arms, and on production that cost 10,098 ms on the saved-country arm because every candidate row
// evaluates all 53 predicates (measured 13 Dec, 684,661 active rows, route order and LIMIT 1000). One escaped
// `imatch` alternation is the same predicate in one evaluation: 211 ms, identical ids in identical order.
//
// These tests pin the shape, the escaping and the case-insensitivity, because each of them fails silently:
// an unescaped `c++` is an invalid regex, an unquoted value breaks PostgREST's or() parse, and `match` instead
// of `imatch` halves the feed.
import { describe, expect, it } from "vitest";
import { buildRelevancePrefilter } from "@/lib/jobs/recommendations";

const clauseFor = (answers: Record<string, any>) => buildRelevancePrefilter(answers as any)!.orClause;

describe("buildRelevancePrefilter clause shape", () => {
  it("emits one title.imatch alternation instead of one title.ilike arm per term", () => {
    const clause = clauseFor({ roles: ["Backend Engineer"], skills: [] });
    const termArms = clause.split(",").filter((p) => p.startsWith("title."));
    expect(termArms.length).toBe(1);
    expect(clause).not.toContain("title.ilike");
    expect(clause.match(/title\.imatch\./g)!.length).toBe(1);
    // The alternation still carries the terms, joined by |.
    expect(clause).toContain("software|developer|backend");
  });

  it("double-quotes the alternation so PostgREST does not parse the parentheses itself", () => {
    // Unquoted, PostgREST answers 400 "invalid regular expression: parentheses () not balanced".
    expect(clauseFor({ roles: ["Backend Engineer"] })).toContain('title.imatch."(');
    expect(clauseFor({ roles: ["Backend Engineer"] })).toMatch(/title\.imatch\."\([^"]*\)"/);
  });

  it("stays case-insensitive: imatch (~*), never match (~)", () => {
    const clause = clauseFor({ roles: ["Backend Engineer"] });
    expect(clause).toContain("title.imatch.");
    expect(clause).not.toMatch(/title\.match\./);
  });

  it("escapes regex metacharacters so a term matches itself and nothing else", () => {
    // `safe()` and the role tokenizer already strip the characters that would restructure the PostgREST clause and
    // split a role on punctuation, so `+` is the operator that reaches the pattern from a real profile ("C++
    // Developer"). Unescaped, `c++` is an invalid regex (measured on prod: 2201B "quantifier operand invalid"), and
    // a `c+` would admit a "C Developer" row. Escaped, it matches the same 539 rows ILIKE '%c++%' matches.
    const clause = clauseFor({ roles: ["C++ Developer"] });
    expect(clause).toContain("c\\+\\+");
    expect(clause).toContain("c\\+\\+ developer");
    const pattern = clause.match(/title\.imatch\."\((.*)\)"/)![1];
    const bare = pattern.split("|").filter((t) => /(?<!\\)[+?^]/.test(t) || /(?<!\\)\./.test(t));
    expect(bare).toEqual([]);
  });

  it("keeps the category arm beside the term arm", () => {
    const clause = clauseFor({ roles: ["Frontend Developer"], categories: ["engineering", "retail"] });
    expect(clause).toMatch(/category\.in\.\([^)]*retail[^)]*\)/);
    expect(clause.split(",").filter((p) => p.startsWith("category.")).length).toBe(1);
  });
});
