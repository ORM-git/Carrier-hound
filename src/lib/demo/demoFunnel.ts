/**
 * The guest demo funnel: the walkthrough a visitor sees before they have an account.
 *
 * Owner, 14 Dec (app chat): a guest who takes the demo sees the five follow-up steps with every job card unblocked,
 * the last step signs them up and sends them to pricing, and coming back from pricing leaves exactly one job open.
 *
 * One page hosts the funnel (`/demo`, the jobs page mounted in demo mode) and the phase lives in the URL, so a
 * reload, a sign-up round trip or a return from pricing all land in the same place with no client storage to lose.
 *
 * Nothing here renders. This module owns the phase names, the URLs the funnel walks, the one predicate that tells a
 * demo-origin pricing visit apart, and the flags the card and filter lanes read through `useDemoFunnel`.
 */

export type DemoPhase = "category" | "tour" | "post_pricing";

/** The demo is the jobs page in demo mode, so this is the only entry the landing links to. */
export const DEMO_ROUTE = "/demo";

export const DEMO_CATEGORY_PARAM = "category";
export const DEMO_PHASE_PARAM = "phase";
export const DEMO_CATEGORY_PHASE = "category";
export const DEMO_POST_PRICING_PHASE = "post_pricing";

/**
 * Marks a pricing URL as the demo's own. The funnel's sign-up has to reach pricing before onboarding (owner, 14 Dec:
 * sign up, then pricing, then onboarding after payment), and this marker is what the auth hand-off reads instead of
 * guessing from a referrer.
 */
export const DEMO_MARKER_PARAM = "demo";
export const DEMO_MARKER_VALUE = "1";

/** Resume is required for an arrival carrying this flag. Only the demo's paid path sets it. */
export const DEMO_REQUIRE_RESUME_PARAM = "requireResume";
export const DEMO_REQUIRE_RESUME_VALUE = "1";

/**
 * Marks that this browser has been through the demo.
 *
 * Owner, 16 Dec 2026: after the demo, a reader goes straight to signup - the Sign up / View demo choice on /start is
 * only for someone who has not seen the demo. The marker is written the moment the reader makes the choice that opens
 * the demo (picks a category), not when they leave it: a reader who presses Apply inside the demo never exits the
 * tour, and the job id in the return path only exists on the Apply route, so neither of those is a reliable signal on
 * its own. This one is written before any of that can happen.
 */
export const DEMO_SEEN_KEY = "cm.demo.seen.v1";

export function markDemoSeen(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DEMO_SEEN_KEY, "1");
  } catch {
    // A browser that refuses storage just means /start offers the choice again; it never blocks the demo.
  }
}

export function hasSeenDemo(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DEMO_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Marks that this browser has already been shown the demo's tour, so it is not opened again.
 *
 * Owner, 16 Dec 2026: the tour appears once, after the choice. It is deliberately NOT the funnel's own marker
 * (GUEST_DEMO_DONE_KEY in the jobs page): that one says the funnel has run and opens the one-open state on a return,
 * and a reader who only dismissed the tour should come back to the demo they were looking at - ten open cards with
 * their scores - not to a masked list.
 */
export const DEMO_TOUR_DISMISSED_KEY = "cm.demo.tourDismissed.v1";

/**
 * The session's own record that the tour has been shown.
 *
 * Main, 19 Dec, from the walker: the tour was one-shot per browser, forever - a dismissal wrote a localStorage flag and
 * nothing ever cleared it, so a reader who dismissed it once (or finished it once) could never see it again without
 * clearing storage, which no reader does. A first-run tour that cannot be replayed is a dead feature the day it is
 * dismissed. So the SUPPRESSION is session-scoped while the local stamps stay as the record they always were: the
 * funnel's one-open return state is keyed to those, and re-arming the tour must not re-open the whole feed.
 */
export const DEMO_TOUR_SESSION_KEY = "cm.demo.tourSession.v1";

export function markDemoTourSeenThisSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(DEMO_TOUR_SESSION_KEY, "1");
  } catch {
    // Storage refused: the tour simply opens again on the next load; it never blocks the demo.
  }
}

export function hasDemoTourBeenSeenThisSession(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(DEMO_TOUR_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

export function markDemoTourDismissed(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DEMO_TOUR_DISMISSED_KEY, "1");
  } catch {
    // Storage refused: the tour simply opens again next time; it never blocks the demo.
  }
  // The suppression itself is this session's: a new session is a new chance to see the tour.
  markDemoTourSeenThisSession();
}

/** Has the tour been dismissed (or finished) in THIS session? The local record alone no longer suppresses it. */
export function hasDemoTourDismissed(): boolean {
  return hasDemoTourBeenSeenThisSession();
}

/**
 * The browser's own record that the demo's tour has been finished or exited.
 *
 * It belongs to the reader who took the tour, not to the browser it was taken in (owner, 30 Dec 2026: "it should be a
 * part that sign up ke baad catagory then demo .. if it deleted still also"). A browser outlives the reader: the same
 * one can carry a guest who took the demo and then signed up, or a reader whose account was deleted and who came back,
 * and the stamp left by the first tells the second the tour is behind them. So a fresh signup clears it - see
 * forgetDemoTourTaken below - and the five steps run again after the category pick.
 */
export const DEMO_TOUR_DONE_KEY = "cm.demo.tourDone.v1";

/**
 * A fresh signup has not seen this account's tour, whatever the browser did before it.
 *
 * Called from /start's just-signed-up branch, the one place every new signup passes through (the auth callback sends
 * them there; see resolvePostAuthDestination). Clearing is the whole change: the stamp is written again the moment the
 * tour is finished or exited, so it keeps meaning "this reader has taken the tour" for the reader who just took it,
 * and stops meaning it for the account that has not.
 */
export function forgetDemoTourTaken(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(DEMO_TOUR_DONE_KEY);
  } catch {
    // Storage refused: the stamp stays, and that reader keeps the behaviour they have today. Never a blocked funnel.
  }
}

/** The five follow-up steps the tour lane owns: AI score, filters, company and designation, details, card click. */
export const DEMO_STEP_COUNT = 5;
export const DEMO_LAST_STEP_INDEX = DEMO_STEP_COUNT - 1;

/** Every flag the rest of the page reads. All off outside the demo, so no surface has to ask "am I in the demo". */
export type DemoFlags = {
  /** This page is the guest demo. */
  demoActive: boolean;
  /** Where in the funnel we are, or null when this is not the demo. */
  demoPhase: DemoPhase | null;
  /** Phase "tour": every card renders fully - logo, all details, nothing masked. */
  demoCardsUnblocked: boolean;
  /** Phase "post_pricing": only demoOpenJobId is fully visible, every other card masked as it is today. */
  demoOneOpenRestMasked: boolean;
  /** The single job left open after the pricing return: the top row of the chosen category. */
  demoOpenJobId: string | null;
  /** The category picked at step 1 - the only filter the demo applies. */
  demoCategory: string;
  /** Phase "category": the feed's own filter bar is not rendered at all. */
  demoFiltersHidden: boolean;
};

export const DEMO_FLAGS_OFF: DemoFlags = {
  demoActive: false,
  demoPhase: null,
  demoCardsUnblocked: false,
  demoOneOpenRestMasked: false,
  demoOpenJobId: null,
  demoCategory: "",
  demoFiltersHidden: false,
};

/**
 * The phase the URL asks for.
 *
 * Owner, 15 Dec, verbatim: "View jobs ke baad catagory mat dikhaoo" - there is no category step any more. The demo
 * opens on the tour: the guest goes from the landing CTA straight to the ten open cards. Only the pricing return is a
 * phase the URL can name, because it is the one state a reader comes back to by URL after the sign-up round trip.
 *
 * `category` is still read from the URL: it is what the post-pricing return carries so the page knows a demo visit is
 * in progress, and an older link that names one keeps working. Since 16 Dec 2026 the chooser renders again - see
 * parseDemoQuery below - so an empty value is the opening state, not the normal case.
 */
export function parseDemoQuery(search: string): { category: string; phase: DemoPhase } {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const category = (params.get(DEMO_CATEGORY_PARAM) || "").trim();
  const rawPhase = params.get(DEMO_PHASE_PARAM);
  // Owner, 16 Dec 2026: "view job then select catagory then demo" - the chooser is back, and it is where the demo
  // opens. This reverses his 15 Dec "View jobs ke baad catagory mat dikhaoo", which is why the phase was never
  // removed from the type: it is read again here rather than added.
  //
  // A URL that names a category is already past the choice (that is what the post-pricing return and an older link
  // carry), so it opens the tour. A bare /demo has nothing chosen yet, so it opens the chooser.
  const phase: DemoPhase =
    rawPhase === DEMO_POST_PRICING_PHASE
      ? "post_pricing"
      : rawPhase === DEMO_CATEGORY_PHASE
        ? "category"
        : category
          ? "tour"
          : "category";
  return { category, phase };
}

/**
 * Where /demo sends a caller now that it is retired as a guest entry.
 *
 * Owner, 15 Dec: the demo runs after sign-up, onboarding and the resume upload, so there is no guest demo to open.
 * Main, 15 Dec: the redirect is answered server-side rather than by the page, so the old demo never renders first - a
 * client redirect still ships the retired page and flashes its persona, its five-step tour and its sample-profile
 * scores before it leaves. A session goes to /jobs; a guest goes to the login door every other guest uses, carrying
 * /jobs as its returnTo. The 13 Dec call stands underneath it ("login jaroori he"): /jobs itself stays gated.
 */
export function demoRetiredTarget(hasSession: boolean): string {
  return hasSession ? "/jobs" : `/login?returnTo=${encodeURIComponent("/jobs")}`;
}

/** The demo's entry state: whether the page is in demo mode, and the params it arrived with. */
export interface DemoEntry {
  active: boolean;
  category: string;
  phase: DemoPhase;
}

/**
 * Is this pathname the demo route?
 *
 * Owner, 16 Dec 2026: every entry into the demo - the landing CTA, the signup card's View demo, /start's View demo and
 * any in-app link - lands on the same address, so the address alone decides demo mode. Nothing else may.
 */
export function isDemoRoute(pathname: string | null | undefined): boolean {
  return (pathname || "").replace(/\/+$/, "") === DEMO_ROUTE;
}

/**
 * Demo mode for a committed pathname, and the entry whose params the page should use.
 *
 * Two owner reports meet here and both must hold:
 * - 14 Dec: the filter-sync effect rewrites the query on its first pass and stripped the demo's own params, so the
 *   first commit keeps the entry captured during the first render rather than re-reading a URL that may already have
 *   been rewritten.
 * - 16 Dec: a client-side arrival at /demo (the signup card's View demo, an in-app link) must enter demo mode exactly
 *   like a full page load. The one-shot capture could not do that, because it ran before the address was /demo.
 *
 * So: the pathname owns demo mode, and every later pathname change re-reads the address. The entry only ever owns the
 * params, and only the first commit is protected from the rewrite.
 */
export function resolveDemoArrival(args: {
  pathname: string | null | undefined;
  search: string;
  firstCommit: boolean;
  captured: DemoEntry | null;
}): { demo: boolean; entry: DemoEntry | null } {
  if (!isDemoRoute(args.pathname)) return { demo: false, entry: args.captured };
  if (args.firstCommit && args.captured) return { demo: true, entry: args.captured };
  return { demo: true, entry: { active: true, ...parseDemoQuery(args.search) } };
}

/** Step 1: the category on its own, so a reload of the chosen category starts the tour instead of asking again. */
export function demoCategoryHref(category: string): string {
  const picked = category.trim();
  return picked ? `${DEMO_ROUTE}?${DEMO_CATEGORY_PARAM}=${encodeURIComponent(picked)}` : DEMO_ROUTE;
}

/** The state a reader comes back to from pricing without paying: one job open, the rest masked. */
export function demoReturnHref(category: string): string {
  const base = demoCategoryHref(category);
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}${DEMO_PHASE_PARAM}=${DEMO_POST_PRICING_PHASE}`;
}

/**
 * The reader's own destination, carried into the demo and consumed only by the routes that leave it.
 *
 * A reader who signs in from a deep link and then picks View demo has chosen to look around, so the demo's own ending
 * stays exactly as it is - this is not a second return funnel, and it never redirects anyone out of the demo. It exists
 * for the one case the fork used to lose: the returnTo that arrived at /start died at the hardcoded "/demo" push, so a
 * reader who then left the demo by its own exit landed on a generic feed instead of the page they signed in for.
 *
 * Stored rather than threaded through the demo's URL, because the demo page rewrites its own address as the reader
 * moves through the tour and would drop a fourth parameter at the first rewrite.
 */
export const DEMO_RETURN_KEY = "cm_demo_return_to";

/**
 * Only a same-site absolute path is ever carried, and it is validated here on the way OUT as well as at /start on the
 * way in: a value that reached storage by another route ("//evil.example", a full URL, a backslash path) is refused at
 * the point it would be navigated to, not only where it was accepted.
 */
function safeCarriedReturn(raw: string | null | undefined): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  return value;
}

/** Remember where this reader was going when they chose the demo. A non-returnable value clears it. */
export function rememberDemoReturn(raw: string | null | undefined): void {
  try {
    const safe = safeCarriedReturn(raw);
    if (safe) window.sessionStorage.setItem(DEMO_RETURN_KEY, safe);
    else window.sessionStorage.removeItem(DEMO_RETURN_KEY);
  } catch {
    // Storage refused (private mode, quota): the reader simply gets the demo's own ending, which is the old behaviour.
  }
}

/** Where the demo hands the reader when they leave it by its own exit: their page if one was carried, else the demo. */
export function carriedDemoReturn(): string | null {
  try {
    return safeCarriedReturn(window.sessionStorage.getItem(DEMO_RETURN_KEY));
  } catch {
    return null;
  }
}

/** The pricing tab, carrying the demo marker and the return state - or the reader's own destination when one was carried. */
export function demoPricingHref(category: string): string {
  const after = carriedDemoReturn() ?? demoReturnHref(category);
  return `/pricing?next=${encodeURIComponent(after)}&${DEMO_MARKER_PARAM}=${DEMO_MARKER_VALUE}`;
}

/**
 * Step 5 for a guest: sign up, then onboarding, then the resume it needs, then pricing, then the return state.
 *
 * Owner, 14 Dec, verbatim: "uske baad sign up and then onboarding then resume uploading then direct pricing page".
 * So the chain is carried by `next` at each hop rather than by any screen hardcoding the next one: sign-up hands the
 * reader to the demo's own onboarding arrival (requireResume), that onboarding's Finish hands them to the demo's own
 * pricing visit (demo marker, return state in its own next), and pricing's "not now" path lands back on the masked
 * feed. Each hop stays a plain same-site path, so every existing returnTo validator keeps working unchanged.
 */
export function demoSignupHref(category: string): string {
  return `/signup?next=${encodeURIComponent(demoOnboardingHref(demoPricingHref(category)))}`;
}

/**
 * Where the tour's last step sends the reader.
 *
 * Owner, 19 Dec 2026 (app chat): "view job ke baad sign up ke baad catagory choose then view demo me 5 then payment
 * then onboarding" - so the tour ends at payment. A reader with an account goes straight to the demo's own pricing
 * visit, which carries the demo's return state in its own `next` for a reader who does not pay, and, once paid, hands
 * them to onboarding and the resume (src/app/pricing/page.tsx). The account step is behind them now, which is why this
 * is no longer the marked chooser the 18 Dec exit looped back to: sign-up already happened before the category.
 *
 * A guest who opened the demo directly still has no account to pay from, so their exit is unchanged: the sign-up that
 * hands them back to the chooser, where the tour runs again over their own rows before it reaches payment.
 */
export function demoExitHref(input: { category: string; signedIn: boolean }): string {
  return input.signedIn ? demoPricingHref(input.category) : demoGuestSignupHref();
}

/**
 * The one sign-up destination for a guest standing on the demo.
 *
 * Owner, 18 Dec 2026: the account comes first, then the category chooser, then that category's rows. Three controls
 * on the demo surface hand a guest to sign-up - the tour's last step, the line under the cards, and Save on a card -
 * and each of them used to write the destination out for itself. The tour's copy was moved to the marked chooser on
 * 19 Dec and the line under the cards kept the pre-reorder "/jobs", so a guest who took the way on from the cap was
 * dropped on the feed with no category and no demo (row 157, read live on d1ff6df167c3 at 07:31 IST). One expression
 * means a copy cannot drift away from the funnel again.
 */
export function demoGuestSignupHref(): string {
  return `/signup?next=${encodeURIComponent(demoEntryHref())}`;
}

/**
 * Where the funnel's sign-up hands the reader: the demo's own category chooser, marked.
 *
 * Owner, 18 Dec 2026 (app chat): "sign up nhi hua he to sign up karake usko catagory choose k liye bolna then dummy
 * score ke sath jobs dikha dena". So the account comes first, then the ask to choose a category, then that category's
 * jobs. The marker is on the destination so the payment gate can tell this arrival from a cold one.
 */
export function demoEntryHref(): string {
  return `${DEMO_ROUTE}?${DEMO_MARKER_PARAM}=${DEMO_MARKER_VALUE}`;
}

/**
 * How the category step was reached, for the one arrival that ends differently.
 *
 * One screen serves two arrivals. The gate sends a reader who already has an account here because they have no category
 * yet: their pick continues to the feed, which is the state the gate is about to serve them (19 Dec 2026). A fresh
 * signup arrives from /start's just-signed-up branch, and their pick opens the five follow-up steps (owner, 30 Dec
 * 2026: "it should be a part that sign up ke baad catagory then demo .. if it deleted still also").
 *
 * The mark is session storage rather than a URL parameter, and that is deliberate: the category step's address is built
 * in two places (the signup chain and the gate) and carried through the funnel, so a parameter would change the URL
 * every existing assertion and every link already in the wild is written against. This mark says one thing - "this
 * arrival came straight from a signup" - and only the signup chain's own branch sets it. The destination is already on
 * the address as `next`; nothing else has to travel.
 */
export const DEMO_SIGNUP_ARRIVAL_KEY = "cm.demo.signupArrival.v1";

/** Called once, from /start's just-signed-up branch, immediately before the category step is opened. */
export function markSignupCategoryArrival(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(DEMO_SIGNUP_ARRIVAL_KEY, "1");
  } catch {
    // Storage refused: the reader takes the gate's path - feed after the pick - which is what they get today.
  }
}

/** Has this tab just come through a signup? Read at the category step, before the pick rewrites the address. */
export function isSignupCategoryArrival(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(DEMO_SIGNUP_ARRIVAL_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Read the mark and remove it in one step, at the moment the category step is entered (main, 30 Dec 2026).
 *
 * The decision is kept in state for the rest of the visit, so the pick still uses it. The key itself is gone before the
 * reader can leave the step unpicked: an abandoned category step used to leave the mark set for the rest of the tab,
 * and the next gate arrival in that tab - a signed-in reader who never signed up there - would have toured on it. Read
 * and remove together, so the two cannot drift apart.
 */
export function consumeSignupCategoryArrival(): boolean {
  const marked = isSignupCategoryArrival();
  clearSignupCategoryArrival();
  return marked;
}

/** The mark is spent once the reader has answered the step, whichever way that answer goes. */
export function clearSignupCategoryArrival(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(DEMO_SIGNUP_ARRIVAL_KEY);
  } catch {}
}

/**
 * The destination a fresh signup's category pick takes the tour to, or null when the pick leaves as it always has.
 *
 * Both halves have to hold. The arrival must be the signup's, and its destination must be the feed - the one destination
 * the tour can hand the reader back to when it ends. A signup heading anywhere else keeps the chain it was promised
 * (matches setup, then plans, then that page), because the tour's own end has nowhere of its own to take them.
 */
export function demoTourAfterCategoryPick(input: {
  signupArrival: boolean;
  next: string | null | undefined;
}): string | null {
  if (!input.signupArrival) return null;
  const next = (input.next || "").trim();
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return null;
  return /^\/jobs(\/|\?|$)/.test(next) ? next : null;
}

/** The category step for a signed-in reader, carrying where the pick hands them next. */
export function categoryStepHref(next: string): string {
  return `${DEMO_ROUTE}?${DEMO_PHASE_PARAM}=${DEMO_CATEGORY_PHASE}&next=${encodeURIComponent(next)}`;
}

/** The post-payment entry: onboarding first, with the resume it needs, then the app. */
export function demoOnboardingHref(next: string): string {
  return `/onboarding?${DEMO_REQUIRE_RESUME_PARAM}=${DEMO_REQUIRE_RESUME_VALUE}&next=${encodeURIComponent(next)}`;
}

/** Is this destination the demo's own pricing visit? Keyed to the explicit marker, never to a referrer. */
export function isDemoOriginTarget(target: string | null | undefined): boolean {
  if (!target) return false;
  const path = target.split(/[?#]/)[0];
  if (path !== "/pricing") return false;
  const queryAt = target.indexOf("?");
  if (queryAt < 0) return false;
  const params = new URLSearchParams(target.slice(queryAt + 1));
  return params.get(DEMO_MARKER_PARAM) === DEMO_MARKER_VALUE;
}

/**
 * Is this destination the demo's own entry, the marked chooser its sign-up lands on? Keyed to the explicit marker, so a
 * cold sign-up that carries a plain /demo keeps the ordinary path, and a lookalike path never matches.
 */
export function isDemoEntryTarget(target: string | null | undefined): boolean {
  if (!target) return false;
  const path = target.split(/[?#]/)[0];
  if (path !== DEMO_ROUTE) return false;
  const queryAt = target.indexOf("?");
  if (queryAt < 0) return false;
  const params = new URLSearchParams(target.slice(queryAt + 1));
  return params.get(DEMO_MARKER_PARAM) === DEMO_MARKER_VALUE;
}

/**
 * Is this destination the demo's own onboarding arrival? It is what the funnel's sign-up lands on.
 *
 * Owner, 18 Dec: the resume now comes after payment on this path too, so the /onboarding handler gates this arrival like
 * every other one - it is sent to /start carrying itself, pays, and comes back to the same step. What still honours the
 * exemption is the public-route block above, where this predicate is one of two demo exemptions that stay as they were.
 */
export function isDemoOnboardingTarget(target: string | null | undefined): boolean {
  if (!target) return false;
  const path = target.split(/[?#]/)[0];
  if (path !== "/onboarding") return false;
  const queryAt = target.indexOf("?");
  if (queryAt < 0) return false;
  const params = new URLSearchParams(target.slice(queryAt + 1));
  return requiresResumeOnboarding(params.get(DEMO_REQUIRE_RESUME_PARAM));
}

/** Does this arrival ask for onboarding to require a resume? */
export function requiresResumeOnboarding(value: string | null | undefined): boolean {
  return value === DEMO_REQUIRE_RESUME_VALUE;
}

/** The last follow-up step is the card click that leaves the tour, so the shell has to know it is showing. */
export function isDemoLastStep(index: number, total: number = DEMO_STEP_COUNT): boolean {
  if (!Number.isFinite(index) || total <= 0) return false;
  return index >= total - 1;
}

export function demoFlagsFor(input: {
  category: string;
  phase: DemoPhase;
  openJobId?: string | null;
}): DemoFlags {
  const phase = input.phase;
  return {
    demoActive: true,
    demoPhase: phase,
    demoCardsUnblocked: phase === "tour",
    demoOneOpenRestMasked: phase === "post_pricing",
    demoOpenJobId: phase === "post_pricing" ? input.openJobId ?? null : null,
    demoCategory: input.category,
    demoFiltersHidden: phase === "category",
  };
}
