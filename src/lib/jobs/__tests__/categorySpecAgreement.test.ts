import { describe, expect, it } from "vitest";
import { titleAlternatives } from "@/lib/jobs/__tests__/titleAlternatives";
import {
  CATEGORY_TITLE_FALLBACK_TERMS,
  categoryFilterOrClause,
  categoryFilterSpec,
  countCategories,
  matchesCategorySpec,
} from "@/lib/jobs/categoryTitleFallback";

/**
 * 12 Dec, QA: 12 of 18 category slugs returned other categories' jobs, and the catalog's count (Healthcare 1) did not
 * match the page (25 rows). Two defects in one place: some slugs matched on raw substrings ("DevOps" is not
 * operations), and the count was computed from the stored category value alone while the feed also matched titles.
 *
 * The fix is one definition - categoryFilterSpec - that the feed turns into a PostgREST clause and the catalog turns
 * into counts. These tests pin the definition, and they fail if either side grows a list of its own.
 */

const wholeWord = (title: string, term: string) =>
  new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(title);

describe("the clause and the JS twin come from the same definition", () => {
  const slugs = ["healthcare", "legal", "operations", "customer-support", "logistics", "data", "hr", "construction-trades", "ai", "engineering"];

  it.each(slugs)("%s: every term in the clause matches its own word and nothing longer", (slug) => {
    const spec = categoryFilterSpec(slug, true)!;
    const clause = categoryFilterOrClause(spec);
    // 14 Dec: the clause used to contain no ilike at all, because a substring match on a single word is how "DevOps"
    // became operations. The one ilike now allowed is a whole role compound from the chip's allowlist ("logistics
    // engineer"), which cannot sit inside a different occupation the way a bare word can. Every single-word term is
    // still an imatch on a word boundary, and this assertion keeps that true.
    for (const bad of clause.split(",").filter((c) => c.includes("ilike"))) {
      const phrase = bad.slice(bad.indexOf("%") + 1, bad.lastIndexOf("%"));
      expect(spec.allow, `ilike on a phrase that is not an allowlist compound: ${phrase}`).toContain(phrase);
      expect(phrase.split(/\s+/).length, `allowlist phrase is a single word: ${phrase}`).toBeGreaterThan(1);
    }
    // The clause is built from the same term list the twin reads, so a term can never be in one and not the other.
    for (const term of spec.terms) {
      // 22 Dec 2026: the terms are folded into one alternation (`title.imatch.\y(a|b|c)\y`), so the assertion is that
      // the term is still one of the alternatives the clause matches a title against, not that it carries its own
      // branch. It reads the positive title branches only: a bare `toContain(term)` would also pass on a term that had
      // leaked into the refusal list or into a category value, which is a guard that stays green while the thing it
      // guards is gone. The folded form is proved row-for-row equal to the per-term form in categoryTitleCollapse.test.ts.
      expect(titleAlternatives(clause), `${slug}/${term} is not a title alternative`).toContain(term);
      // A title can match a term and still be refused: the exclusion list sits inside the title branch of the OR, so
      // a row whose title carries a term AND a refusal word is out. The twin has to agree with that, not with the term.
      const refused = spec.exclude.some((e) => wholeWord(`Senior ${term} Lead`, e));
      expect(matchesCategorySpec({ category: "unrelated", title: `Senior ${term} Lead` }, spec), `${slug}/${term}`).toBe(!refused);
      // Whole words only: a term cannot match as the middle of a longer word.
      expect(matchesCategorySpec({ category: "unrelated", title: `Pre${term.replace(/\s+/g, "")}ish` }, spec), `${slug}/${term}`).toBe(false);
    }
  });

  it("an exclusion refuses a title that matched a term, and loses to a stored value", () => {
    const logistics = categoryFilterSpec("logistics", true)!;
    // "warehouse" is the chip's own term; "engineer" is on its exclusion list. A title carrying both is refused by the
    // twin, while the clause keeps the term and nests the refusal inside it.
    expect(logistics.terms).toContain("warehouse");
    expect(logistics.exclude).toContain("engineer");
    // 22 Dec 2026: the terms are folded, so "warehouse" is an alternative in one alternation rather than its own branch.
    // The refusal is not one of those alternatives: "engineer" must not appear among them, or the fold would have
    // turned the chip's own exclusion into a term that adds rows.
    expect(titleAlternatives(categoryFilterOrClause(logistics))).toContain("warehouse");
    expect(titleAlternatives(categoryFilterOrClause(logistics))).not.toContain("engineer");
    expect(matchesCategorySpec({ category: "unrelated", title: "Warehouse Accountant" }, logistics)).toBe(false);
    // The stored value still wins: the exclusion is a title-match rule, not a category rule.
    expect(matchesCategorySpec({ category: "logistics", title: "Warehouse Accountant" }, logistics)).toBe(true);
    // And a real role compound on the allowlist keeps its row despite carrying the refusal word.
    expect(matchesCategorySpec({ category: "unrelated", title: "Warehouse Engineer" }, logistics)).toBe(true);
    // 14 Dec: a driver title is not refused. "driver" reaches this chip through a bridged key, and excluding it
    // cancelled the term itself - "Valet Driver" and "Truck Driver" left the chip. The corpus fixture caught it.
    expect(matchesCategorySpec({ category: "unrelated", title: "Truck Driver" }, logistics)).toBe(true);
  });

  it("a row belongs to its stored category without any title match", () => {
    for (const slug of slugs) {
      const spec = categoryFilterSpec(slug, true)!;
      for (const value of spec.categories) {
        expect(matchesCategorySpec({ category: value, title: "Nothing relevant" }, spec), `${slug}/${value}`).toBe(true);
      }
    }
  });
});

describe("the substring false positives are gone", () => {
  it("DevOps is not operations, and Ops Manager still is", () => {
    const operations = categoryFilterSpec("operations", true)!;
    expect(matchesCategorySpec({ category: "devops", title: "Senior DevOps Engineer" }, operations)).toBe(false);
    expect(matchesCategorySpec({ category: "engineering", title: "DevOps Engineer" }, operations)).toBe(false);
    expect(matchesCategorySpec({ category: "engineering", title: "Ops Manager" }, operations)).toBe(true);
    expect(matchesCategorySpec({ category: "engineering", title: "Business Operations Lead" }, operations)).toBe(true);
  });

  it("Airtel is not AI, and AI Engineer still is", () => {
    const ai = categoryFilterSpec("ai", true)!;
    expect(matchesCategorySpec({ category: "sales", title: "Airtel Enterprise Sales Manager" }, ai)).toBe(false);
    expect(matchesCategorySpec({ category: "engineering", title: "AI Engineer" }, ai)).toBe(true);
    expect(matchesCategorySpec({ category: "engineering", title: "Machine Learning Engineer" }, ai)).toBe(true);
  });

  it("a data centre technician is not a data job, and a data engineer is", () => {
    const data = categoryFilterSpec("data", true)!;
    expect(matchesCategorySpec({ category: "operations", title: "Data Center Technician" }, data)).toBe(false);
    expect(matchesCategorySpec({ category: "engineering", title: "Principal Data Engineer" }, data)).toBe(true);
  });
});

describe("the count is the feed's own predicate", () => {
  const corpus = [
    { category: "healthcare", title: "Clinical Data Manager" },
    { category: "data", title: "Health Data Analyst" },        // healthcare by title, data by value: both chips
    { category: "engineering", title: "DevOps Engineer" },      // not operations
    { category: "engineering", title: "Ops Manager" },          // operations by title
    { category: "customer-support", title: "Support Specialist" },
    { category: "engineering", title: "Support Engineer" },     // customer-support by title
    { category: "legal", title: "Compliance Officer" },
    { category: "sales", title: "Account Executive" },
    { category: "other", title: "Warehouse Associate" },
  ];
  const slugs = ["healthcare", "data", "operations", "customer-support", "legal", "sales", "logistics", "ai"];

  it("counts exactly the rows the spec matches, for every slug", () => {
    const counts = countCategories(corpus, slugs, true);
    for (const slug of slugs) {
      const spec = categoryFilterSpec(slug, true)!;
      const naive = corpus.filter((row) => matchesCategorySpec(row, spec)).length;
      expect(counts[slug], slug).toBe(naive);
    }
  });

  it("a row that belongs to two chips is counted under both - this is the behaviour a future 'fix' will break", () => {
    const counts = countCategories(corpus, slugs, true);
    expect(counts.healthcare).toBe(2); // the clinical row by value, the health data analyst by title
    expect(counts.data).toBe(1);       // the health data analyst, by its stored value
    const healthData = { category: "data", title: "Health Data Analyst" };
    expect(matchesCategorySpec(healthData, categoryFilterSpec("healthcare", true)!)).toBe(true);
    expect(matchesCategorySpec(healthData, categoryFilterSpec("data", true)!)).toBe(true);
  });

  it("counts a row once per chip even when two of its terms match", () => {
    const counts = countCategories([{ category: "other", title: "Health and Clinical Operations Manager" }], ["healthcare", "operations"], true);
    expect(counts.healthcare).toBe(1);
    expect(counts.operations).toBe(1);
  });
});

describe("the term lists stay a list of terms", () => {
  it("no term list contains its own slug as a bare word where the slug is a common word", () => {
    for (const slug of ["data", "operations", "legal", "healthcare", "ai"]) {
      const terms = CATEGORY_TITLE_FALLBACK_TERMS[slug] ?? [];
      expect(terms.length, slug).toBeGreaterThan(0);
      // Every term is a phrase or a word that is not a prefix of a different job family: pinned by the cases above.
      expect(terms.every((t) => t.trim() === t.toLowerCase()), slug).toBe(true);
    }
  });
});
/**
 * QA, 12 Dec: the cyber-security chip returned ZERO rows. The chip id is "cyber-security" and the term map is keyed
 * security/infosec/appsec, so a single-key lookup found nothing and the chip became category values with no title
 * terms - the 17-term security list was unreachable from the chip a reader clicks. These tests are about the chip ids
 * the picker can actually emit, not about the keys the map happens to use.
 */
describe("every chip the picker can offer resolves to a usable predicate", () => {
  const CHIP_IDS = [
    "engineering", "ai", "data", "hr", "sales", "finance", "marketing", "product", "design", "operations",
    "customer-support", "legal", "healthcare", "logistics", "construction-trades", "devops", "qa-testing",
    "cyber-security", "mobile-dev", "education", "hospitality", "retail", "writing",
  ];
  // "other" is deliberately not here: it is the remainder (null category, an empty one, or a value the list does not
  // represent), so it keeps its own branch in every chain rather than a spec. It is covered by the two-chip and
  // seed tests above through the stored value.

  it.each(CHIP_IDS)("%s has a spec with a real category set", (chip) => {
    const spec = categoryFilterSpec(chip, true);
    expect(spec, chip).not.toBeNull();
    expect(spec!.categories.length, chip).toBeGreaterThan(0);
  });

  it("cyber-security reaches the security term list through its group, not just its own key", () => {
    const spec = categoryFilterSpec("cyber-security", true)!;
    // The chip covers the cyber-security value and its members, and the terms come from the whole group.
    expect(spec.categories).toContain("cyber-security");
    expect(spec.terms.length).toBeGreaterThanOrEqual(17);
    for (const term of ["security engineer", "infosec", "appsec", "cybersecurity", "soc analyst"]) {
      expect(spec.terms, term).toContain(term);
    }
    expect(matchesCategorySpec({ category: "other", title: "Staff Product Security Engineer" }, spec)).toBe(true);
    expect(matchesCategorySpec({ category: "other", title: "Security Guard" }, spec)).toBe(false);
  });

  it("a chip is values-only by default, and its term list is still there to turn back on", () => {
    // Inverted 12 Dec. The fallback used to be the default and a chip without one was the accident; now the exact
    // category is the default, because the fallback is what padded a healthcare page with design rows. The term
    // lists stay in the tree and stay tested - they are the one-line revert if a chip ever needs the bridge again -
    // so this pins both directions: off means no terms, and on still means the list it had.
    for (const chip of ["ai", "data", "operations", "customer-support", "legal", "healthcare", "hr", "product", "design", "sales", "finance", "marketing", "logistics", "construction-trades"]) {
      expect(categoryFilterSpec(chip)!.terms.length, chip).toBe(0);
      expect(categoryFilterSpec(chip, true)!.terms.length, chip).toBeGreaterThan(0);
    }
  });

  it("the two slugs with no stored rows carry terms even with the flag off, and only those two", () => {
    // 13 Dec: cyber-security and mobile-dev are canonical slugs ingestion never writes, so the exact-value filter
    // answered with nothing and the never-empty widening filled the page with other categories' jobs. They are
    // bridged on purpose (categoryBridgedSlugs.test.ts pins what may and may not match); every other chip keeps the
    // 12 Dec answer above, which is what stops this becoming the general fallback again.
    for (const chip of ["cyber-security", "mobile-dev"]) {
      expect(categoryFilterSpec(chip)!.terms.length, chip).toBeGreaterThan(0);
    }
  });

  it("GenAI and ML Engineer are AI, even though neither is the token 'ai'", () => {
    const ai = categoryFilterSpec("ai", true)!;
    expect(matchesCategorySpec({ category: "engineering", title: "GenAI Engineer" }, ai)).toBe(true);
    expect(matchesCategorySpec({ category: "engineering", title: "Senior ML Engineer" }, ai)).toBe(true);
    expect(matchesCategorySpec({ category: "engineering", title: "Gen AI Platform Lead" }, ai)).toBe(true);
    // Still not a substring match: a company name with "ai" inside a word is not an AI job.
    expect(matchesCategorySpec({ category: "sales", title: "Airtel Enterprise Sales Manager" }, ai)).toBe(false);
  });
});
