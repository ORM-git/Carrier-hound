/**
 * Where a card's Apply ended up (main, 28 Dec 2026).
 *
 * A card Apply that is blocked sends the reader to the plans destination, and that is all the card can know: the
 * middleware then decides, at the arrival, whether a setup-incomplete reader goes to `/onboarding` first
 * (`src/lib/auth/setupBeforePayment.ts`, wired at `middleware.ts:808`). So "hit a paywall" and "was sent to setup"
 * cannot be told apart on the card - only on the page the reader actually lands on.
 *
 * This reads the marker the card leaves in the query chain, so both arrivals can report the same fact from the same
 * source. It walks `next` because the marker survives a hop: a card tap becomes
 * `/pricing?next=/jobs?id=..&from=card_apply`, and a setup-incomplete reader is redirected to
 * `/onboarding?next=<that whole pricing path>`.
 */

/** The query parameter the card adds, and the only value it adds it with. */
export const CARD_APPLY_PARAM = "from";
export const CARD_APPLY_VALUE = "card_apply";

export interface CardApplyArrival {
  from: "card_apply";
  /** The job the reader was applying to, when the chain still carries it. */
  jobId: string | null;
}

/** How far down the `next` chain to look. A card tap nests two hops; more than that is not this funnel. */
const MAX_HOPS = 4;

/**
 * The query of one hop. A hop is either a page's own `location.search` ("?a=1") or a whole path carried in `next`
 * ("/jobs?id=abc"), so the path is dropped before parsing - `new URLSearchParams("/jobs?id=abc")` reads the key
 * "/jobs?id" and silently finds nothing.
 */
function paramsOf(hop: string): URLSearchParams {
  const q = hop.indexOf("?");
  return new URLSearchParams(q >= 0 ? hop.slice(q + 1) : hop);
}

/**
 * The card-apply arrival for this page, or null when the reader did not come from a card.
 *
 * Reads the page's own query first, then each `next` it carries, so an arrival at either `/pricing` or `/onboarding`
 * answers the same question the same way.
 */
export function cardApplyArrival(search: string): CardApplyArrival | null {
  if (!search) return null;
  let current = search.startsWith("?") ? search.slice(1) : search;
  let jobId: string | null = null;
  let marked = false;
  for (let hop = 0; hop < MAX_HOPS && current; hop += 1) {
    const params = paramsOf(current);
    // The marker and the job can sit on different hops: the card puts both on the plans URL, and the setup redirect
    // wraps that URL in `next`. So the whole chain is read before either answer is returned.
    if (!jobId) jobId = params.get("id") ?? null;
    if (params.get(CARD_APPLY_PARAM) === CARD_APPLY_VALUE) marked = true;
    const next = params.get("next");
    if (!next) break;
    current = next;
  }
  return marked ? { from: "card_apply", jobId } : null;
}
