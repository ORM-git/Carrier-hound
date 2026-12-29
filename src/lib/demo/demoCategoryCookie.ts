/**
 * The category a reader picked in the demo's category step, and the marker that says a /jobs request was served to a
 * reader who has not paid and has not finished onboarding.
 *
 * Owner, 19 Dec 2026: "after sign-in, let them choose the category, and default it to Computer Science" - a signed-in
 * reader who has paid nothing still gets five open cards of their category on /jobs, the rest masked. Onboarding is
 * not the precondition for that; the category is.
 *
 * Which makes the category load-bearing on a cold load: the gate in src/middleware.ts has to decide whether to serve
 * /jobs or send the reader to the category step, and /jobs has to know which category to open, both before any account
 * read has happened. A cookie is the cheapest place that answers both: middleware reads it on the request, and the page
 * reads it with no server round trip. It is also the first durable record of a picked category anywhere in the product -
 * signup does not store one, the profile does not, and before this the URL was the only place it lived.
 *
 * Per browser, not per account, and that is the accepted cost: a reader on a second device picks once more. The
 * alternative is a profile write, which is a schema change.
 */

import { resolveCategorySlug } from "@/lib/taxonomy";

/** The picked category. Read by the gate and by the page. */
export const DEMO_CATEGORY_COOKIE = "cm_demo_category";

/**
 * Whose pick it is (29 Dec 2026).
 *
 * The cookie has no owner of its own, and a browser can be shared: without this, one reader's pick seeds the next
 * reader's account and the second reader is never asked. The owner cookie carries the user id the pick was made under,
 * and the gate adopts a pick only when it is unstamped (written before this existed) or stamped with the same id.
 */
export const DEMO_CATEGORY_OWNER_COOKIE = "cm_demo_category_owner";

/**
 * Set by the gate on the one request it serves to an unpaid, not-yet-onboarded reader. Short-lived on purpose: it
 * marks a single arrival, so a reader who pays or finishes onboarding stops getting the demo window as soon as the
 * gate stops setting it. The page clears it after it has read it.
 */
export const DEMO_WINDOW_COOKIE = "cm_demo_window";

/** How long the arrival marker may live. Long enough for the reader to land, short enough that a stale one cannot
 * outlive the state that produced it. */
export const DEMO_WINDOW_COOKIE_MAX_AGE_SECONDS = 60 * 30;

/**
 * The picker's default, and the value a reader who just continues gets without touching it.
 *
 * Owner, 19 Dec: "default me computer science rakhdo". The category set is frozen to what the phone list shows and new
 * categories wait, so the default is the catalog's own software/engineering function rather than a new entry -
 * "Computer Science" is the intent, and this is the closest real value in the frozen set.
 */
export const DEMO_DEFAULT_CATEGORY = "engineering";

/**
 * The stored "the category step was answered without a pick" value.
 *
 * Defect it closes (SPEC 20, 29 Dec 2026): the skip button wrote `DEMO_DEFAULT_CATEGORY` "the same way a pick is", so a
 * default nobody chose was stored as an answer and the next visit seeded it into the feed as a filter - the badge said
 * one filter while the reader had chosen nothing. A default must never be readable as a choice.
 *
 * Why a sentinel and not an absent cookie: the gate (`src/middleware.ts:911`) splits on the cookie's PRESENCE. No
 * cookie means "this reader has not answered the category step" and it redirects them there, which is exactly the dead
 * end the skip button exists to avoid. So the step has to leave a cookie behind, and that cookie has to be able to say
 * "answered, nothing picked".
 *
 * It is deliberately not a taxonomy value: no category in the catalog can produce it, and a cell asserts that, so a
 * future category cannot collide with it. Nothing may ever show it - every reader goes through demoCategoryPick below,
 * which answers "" for it.
 */
export const DEMO_CATEGORY_NO_PICK = "__none__";

/**
 * True when the value is one of the catalog's own slugs (29 Dec 2026).
 *
 * The pick is the one input a reader can edit by hand - it is a cookie - and it is then sent to the route as `category`,
 * which answers 400 UNKNOWN_CATEGORY for anything it cannot honour. So a value that is not a catalog slug is not a
 * pick: the writer stores the no-pick sentinel instead, and the gate treats a hand-set value as no answer rather than
 * passing it through to a 400.
 */
export function isCatalogCategory(value: string | null | undefined): boolean {
  // The same resolver the routes use, so "accepted here" and "not a 400 there" are one question. A slug and an alias
  // both pass - the demo's own default is the alias "engineering", which the taxonomy resolves to "software" - and
  // anything the route would refuse is refused here too.
  return Boolean(resolveCategorySlug((value || "").trim()));
}

/**
 * The pick this browser may be credited with, for this reader (29 Dec 2026).
 *
 * A pick is adopted when it is unstamped or stamped with the same user id, and only when it is a catalog slug or the
 * no-pick sentinel. Anything else - another reader's pick on a shared browser, or a hand-set value - is no answer.
 */
export function adoptedCategory(
  rawCategory: string | null | undefined,
  rawOwner: string | null | undefined,
  userId: string | null | undefined
): string {
  const value = (rawCategory || "").trim();
  if (!value) return "";
  const owner = (rawOwner || "").trim();
  // Owner's rule, 29 Dec 2026: the category step must not be once-only, and after an account is deleted and someone
  // signs up again it must still show. A pick carrying no stamp cannot say whose it is, so it is never adopted -
  // accepting one is how a pick made before the stamp existed satisfied the gate for a different account on the same
  // browser. This reverses the "per browser, not per account" decision recorded at the top of this file, because that
  // decision cannot satisfy the rule above. It is safe to tighten only together with the two writers below: the gate
  // stamps the owner before it shows the step, and the page keeps that stamp when it answers before the account has
  // loaded.
  if (!owner || !userId || owner !== userId) return "";
  if (value === DEMO_CATEGORY_NO_PICK) return value;
  return isCatalogCategory(value) ? value : "";
}

/** The reader's actual pick, or "" when the cookie is absent or holds the no-pick sentinel. */
export function demoCategoryPick(raw: string | null | undefined): string {
  const value = (raw || "").trim();
  if (!value || value === DEMO_CATEGORY_NO_PICK) return "";
  return value;
}

/** The category to open the window on: the reader's pick when there is one, the default otherwise. */
export function demoCategoryOrDefault(raw: string | null | undefined): string {
  return demoCategoryPick(raw) || DEMO_DEFAULT_CATEGORY;
}

/** Read a cookie from a `Cookie:` header or `document.cookie`. One parser for both sides. */
export function readCookieValue(cookieHeader: string | null | undefined, name: string): string {
  const raw = cookieHeader || "";
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return "";
}

/** A year: the pick outlives the demo, because it is the reader's answer, not the demo's state. */
const CATEGORY_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/** True when the gate marked this arrival as the demo window. */
export function hasDemoWindowMarker(cookieHeader: string | null | undefined): boolean {
  return readCookieValue(cookieHeader, DEMO_WINDOW_COOKIE) === "1";
}

/**
 * Record the category step's answer. Client-side only: the step happens in the browser.
 *
 * It does NOT coerce: handed no real category it stores `DEMO_CATEGORY_NO_PICK`, so a caller passing a default can
 * never turn that default into a stored pick. The default is applied where it is read (demoCategoryOrDefault), which is
 * the only place it belongs.
 */
export function writeDemoCategoryCookie(category: string, userId?: string | null): void {
  if (typeof document === "undefined") return;
  const picked = demoCategoryPick(category);
  // Only a catalog slug is a pick (29 Dec 2026): anything else is stored as "answered, nothing picked" rather than
  // handed to the route as a category it will refuse.
  const value = encodeURIComponent(isCatalogCategory(picked) ? picked : DEMO_CATEGORY_NO_PICK);
  document.cookie = `${DEMO_CATEGORY_COOKIE}=${value}; path=/; max-age=${CATEGORY_COOKIE_MAX_AGE_SECONDS}; samesite=lax; secure`;
  // Stamped with the reader it belongs to, so a shared browser cannot credit one reader's pick to another.
  if (userId) {
    document.cookie = `${DEMO_CATEGORY_OWNER_COOKIE}=${encodeURIComponent(userId)}; path=/; max-age=${CATEGORY_COOKIE_MAX_AGE_SECONDS}; samesite=lax; secure`;
  } else if (!/(?:^|;\s*)sb-[^=;]*-auth-token(?:\.\d+)?=/.test(document.cookie)) {
    // A signed-out reader's answer has no owner to file it against, so the stamp is dropped. But when a session cookie
    // IS present and no userId was passed, the page simply has not loaded the account yet: clearing the stamp here
    // would leave an unstamped pick, and adoptedCategory() now refuses those - the reader would be sent back to this
    // step on every load. The gate stamped this browser before showing the step, so that stamp stays.
    document.cookie = `${DEMO_CATEGORY_OWNER_COOKIE}=; path=/; max-age=0; samesite=lax; secure`;
  }
}

/**
 * Drop the arrival marker once the page has read it. The marker is one arrival, not a mode: leaving it set would keep
 * painting the window for a reader who has since paid or finished onboarding.
 */
export function clearDemoWindowMarker(): void {
  if (typeof document === "undefined") return;
  document.cookie = `${DEMO_WINDOW_COOKIE}=; path=/; max-age=0; samesite=lax; secure`;
}
