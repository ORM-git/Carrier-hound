import { COMPANY_CATEGORY_LABELS, normalizeIndustryList, type CompanyCategoryId } from "@/lib/preferences/advancedFilters";

/**
 * The Company type part of the match score (owner, 13 Dec: a third named part beside experience and skill, each with
 * its own number rather than one opaque percentage).
 *
 * It is called Company type because that is what the data is: `companies.category` classifies an EMPLOYER into four
 * buckets - MNC / Big Tech, Product / YC, Startups, Indian IT & Other - and `preferredIndustries` stores those same
 * four ids. Naming it "Industry" would put a real number under a label that describes something else, which is the
 * failure this codebase keeps producing. The 95.2% of active rows whose company has a category get a verdict; the
 * rest are unknown.
 *
 * The evidence is binary, so the number is: 100 when the employer's type is one the reader targets, 0 when it is not.
 * A row with no company category, or a reader who has chosen no company types, is **unknown** - never 0, because 0
 * would claim the employer's type is wrong when the truth is that nobody recorded it.
 *
 * Shown beside the score, not folded into it: renormalising the total over the parts that exist would move every
 * number on the site, which is the owner's decision rather than a side effect of adding a part.
 */
export type CompanyTypeVerdict = "match" | "different" | "unknown";

export type CompanyTypeFit = {
  verdict: CompanyTypeVerdict;
  /** The employer's type as the row carries it, or null when the row has none. */
  category: string | null;
  /** The reader-facing label for that type, or null when there is no category. */
  label: string | null;
  /** 100 for a match, 0 for a different type, null when unknown. Never a number without evidence. */
  score: number | null;
};

export function companyTypeFit(
  companyCategory: string | null | undefined,
  preferredCompanyTypes: readonly string[] | null | undefined
): CompanyTypeFit {
  const category = String(companyCategory ?? "").trim();
  const targets = normalizeIndustryList(preferredCompanyTypes ?? []);
  const known = (COMPANY_CATEGORY_LABELS as Record<string, string>)[category] ?? null;
  if (!known || targets.length === 0) {
    return { verdict: "unknown", category: known ? category : null, label: known, score: null };
  }
  const match = (targets as readonly string[]).includes(category as CompanyCategoryId);
  return { verdict: match ? "match" : "different", category, label: known, score: match ? 100 : 0 };
}
