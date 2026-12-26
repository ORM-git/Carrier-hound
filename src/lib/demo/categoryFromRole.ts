/**
 * The category a reader's own step-1 role implies (row 406, 26 Dec 2026).
 *
 * The category the feed opens on has exactly one durable home: the `cm_demo_category` cookie, and it is written only by
 * the demo's category step (`jobs/page.tsx:4629` pick, `:4649` skip). The signup funnel never reaches that step - it goes
 * sign-in -> /pricing -> /onboarding -> /jobs, and by the time the reader arrives the account is completed, so the
 * middleware gate that sends an unpaid, not-onboarded reader to the step never fires. The reader lands on Category All
 * with no parameter and nothing telling them a choice was lost.
 *
 * So the handoff records one. The reader did choose something: step 1 asks for a role. This maps that role to the
 * category it means, using the term lists the title fallback already carries, and returns null when nothing matches so
 * the caller can fall back to the product's stated default.
 *
 * A term matches a role when the role contains it as a whole word, or the term contains the role as a whole word. The
 * second direction is what maps a short pick ("Nurse") onto a longer term ("registered nurse"); the whole-word rule is
 * what keeps "Christian" out of hr and "production" out of product, which is the reason those lists are word-matched.
 */

import { CATEGORY_TITLE_FALLBACK_TERMS } from "@/lib/jobs/categoryTitleFallback";

const WORD = "a-z0-9_";
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when `term` and `text` contain each other as a whole word, either way round. */
function mentions(text: string, term: string): boolean {
  if (!term) return false;
  const word = (value: string) => new RegExp(`(?<![${WORD}])${escape(value)}(?![${WORD}])`, "i");
  // Either direction: a longer role carries the term ("backend engineer" carries "engineer"), and a short pick is
  // carried by a longer term ("nurse" is carried by "registered nurse").
  return word(term).test(text) || word(text).test(term);
}

/** The category slug a role label implies, or null when the role names nothing the lists know. */
export function categoryForRole(role: string | null | undefined): string | null {
  const text = (role || "").trim().toLowerCase();
  if (text.length < 3) return null;
  for (const [slug, terms] of Object.entries(CATEGORY_TITLE_FALLBACK_TERMS)) {
    if (terms.some((term) => mentions(text, term))) return slug;
  }
  // Engineering is absent from the title-fallback list on purpose there - it is the list's own default - but a role
  // still has to map to it here, and "Backend Engineer" is the role our own step 1 offers. Checked AFTER the map so a
  // more specific slug wins: "support engineer" is customer-support, not engineering.
  if (ENGINEERING_TERMS.some((term) => mentions(text, term))) return "engineering";
  return null;
}

/** The terms that map a role to engineering, the one slug the title-fallback list leaves to its default. */
const ENGINEERING_TERMS = [
  "engineer",
  "engineering",
  "software",
  "developer",
  "programmer",
  "sre",
  "devops",
  "backend",
  "back end",
  "frontend",
  "front end",
  "full stack",
] as const;

/** The first of the reader's roles that maps, or null. */
export function categoryForRoles(roles: readonly string[] | null | undefined): string | null {
  for (const role of roles || []) {
    const slug = categoryForRole(role);
    if (slug) return slug;
  }
  return null;
}
