import { getBuildId } from "@/lib/analytics/posthog";

/**
 * A tab left open across a deploy keeps running the build it loaded.
 *
 * Live, 29 Dec 2026: the owner clicked Pricing in a tab that had been open since before the previous deploy and got
 * the sidebar, the PRICING heading and an empty content pane. Nothing in the new build was broken - the route his tab
 * asked for did not exist in the build it was running, so the client painted nothing under a shell that was already
 * on screen. A reader in that position has no way to know a reload would fix it, and it looks like a dead site. The
 * same symptom is what put the /pricing error boundary in place on 22 Dec.
 *
 * This module answers one question, two ways: has the build changed under this tab, and did a route's code fail to
 * load? Either answer is a single reload, and only a single one: a deploy that is genuinely broken must not be able
 * to turn every open tab into a reload loop.
 *
 * It is deliberately not a poller and not a timer, except on /pricing, where an old page shows an old price
 * (PriceFreshnessWatcher). It reads /api/version when the tab is looked at again, because
 * that is the moment the stale build would be seen, and it stays silent while the reader is mid-form.
 */

/** Where the one-reload-per-build-pair decision is remembered. Session-scoped: a new tab decides for itself. */
export const STALE_BUILD_RELOAD_KEY = "cm_stale_build_reload";
/** Where the one-reload-per-session decision for a route chunk that failed to load is remembered. */
export const CHUNK_RELOAD_KEY = "cm_chunk_reload";

/** The endpoint that owns "which build is this". Same answer /api/version gives a live check. */
const VERSION_ENDPOINT = "/api/version";
/** Two checks closer together than this are the same look, not two: focus and visibility fire together. */
const CHECK_THROTTLE_MS = 60_000;

export type BuildCheckOutcome = "reloaded" | "kept";

export type BuildReloadDecision =
  | { reload: true; reason: "build-changed"; pair: string }
  | { reload: false; reason: "no-identity" | "no-answer" | "same-build" | "already-reloaded" };

/**
 * Whether this tab is running a build the server no longer serves.
 *
 * Pure, so the loop rule is testable without a browser: the decision is remembered as the pair of builds
 * (`loaded->served`), not as a bare "we reloaded once". After the reload the tab runs `served`, so the next check
 * compares a different pair and a real second deploy still gets its reload - while a CDN that keeps serving the old
 * document produces the same pair again and is left alone instead of reloading forever.
 */
export function decideBuildReload(input: {
  ownBuildId: string;
  servedBuildId: string | null | undefined;
  lastReloadPair: string | null | undefined;
}): BuildReloadDecision {
  const own = (input.ownBuildId ?? "").trim();
  // A build with no identity cannot compare itself with anything. Local dev and a preview built without the build
  // variable land here, and guessing would reload a page that is perfectly current.
  if (!own || own === "unknown") return { reload: false, reason: "no-identity" };
  const served = (input.servedBuildId ?? "").trim();
  if (!served) return { reload: false, reason: "no-answer" };
  if (served === own) return { reload: false, reason: "same-build" };
  const pair = `${own}->${served}`;
  if ((input.lastReloadPair ?? "").trim() === pair) return { reload: false, reason: "already-reloaded" };
  return { reload: true, reason: "build-changed", pair };
}

export type StaleBuildDeps = {
  /** The build this document was compiled from. */
  ownBuildId: string;
  storage: Pick<Storage, "getItem" | "setItem">;
  /** One navigation to the same URL. Injected so the test can count it. */
  reload: () => void;
  /** The server's current build id, or null when it did not answer. */
  readServedBuildId: () => Promise<string | null>;
  /**
   * True while the reader is in the middle of something a reload would throw away - a focused field, a card being
   * typed into. The check then waits for the next look instead of reloading under their hands.
   */
  isBusy?: () => boolean;
};

/** Ask the server which build it serves, and reload once if this tab is on an older one. */
export async function checkForNewBuild(deps: StaleBuildDeps): Promise<BuildCheckOutcome> {
  if (deps.isBusy?.()) return "kept";

  let servedBuildId: string | null = null;
  try {
    servedBuildId = await deps.readServedBuildId();
  } catch {
    // A build check that cannot reach the server is not a reason to touch the page. Silence is the safe answer.
    return "kept";
  }

  const decision = decideBuildReload({
    ownBuildId: deps.ownBuildId,
    servedBuildId,
    lastReloadPair: deps.storage.getItem(STALE_BUILD_RELOAD_KEY),
  });
  if (!decision.reload) return "kept";

  // Written before the reload, not after: the page is about to be replaced, and the marker is what stops the reload
  // from being the first of many.
  deps.storage.setItem(STALE_BUILD_RELOAD_KEY, decision.pair);
  deps.reload();
  return "reloaded";
}

/**
 * Reload once when a route's own code failed to load, which is the other half of the same failure: the shell is on
 * screen and the pane below it never arrives.
 *
 * One reload per session, not one per build: this fires on a chunk the browser could not fetch, and if the deploy
 * itself is broken the reload lands on the same breakage. Reloading again would be the loop.
 */
export function reloadOnceForFailedChunk(deps: {
  storage: Pick<Storage, "getItem" | "setItem">;
  reload: () => void;
}): boolean {
  if (deps.storage.getItem(CHUNK_RELOAD_KEY) === "1") return false;
  deps.storage.setItem(CHUNK_RELOAD_KEY, "1");
  deps.reload();
  return true;
}

/** Messages browsers and Next use when a chunk fetch fails. Matched, never parsed. */
const CHUNK_FAILURE_PATTERN = /ChunkLoadError|Loading chunk [\w-]+ failed|Failed to load chunk|error loading dynamically imported module/i;

/** Inputs that hold no typed text. The auto-renew box on /pricing keeps the focus after a tick, and that used to switch
 * the guard off for a reader who was one press away from paying (31 Dec 2026). */
const NOT_TYPING = ["checkbox", "radio", "button", "submit"];

/**
 * True while a payment is open on /pricing. A reader who pays in a UPI app leaves the tab and comes back, and that look
 * used to be able to reload the page under the open payment sheet when a deploy had landed in between. The path is part
 * of the answer, so a checkout that never said it closed cannot switch the guard off on every other page.
 */
let checkoutOpen = false;
export function noteCheckout(event: Event): void {
  checkoutOpen = event.type === "cm:checkout-open";
}

/** True while a reload would lose something: a field, editor or select in use, an open payment, or the open wheel. */
function readerIsBusy(): boolean {
  if (typeof document === "undefined") return false;
  if (window.location.pathname.startsWith("/pricing") && (checkoutOpen || document.querySelector("#cmScrim.show"))) return true;
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  if (tag === "INPUT" && NOT_TYPING.includes((active as HTMLInputElement).type)) return false;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return active instanceof HTMLElement && active.isContentEditable;
}

/** How long after mount the first look happens. Deferred past hydration: a reload during the first paint is a reload
 * nobody sees the reason for, and a deploy can land between this document being fetched and this code running, so the
 * first look is part of the guard rather than an optimisation. */
export const FIRST_LOOK_MS = 2000;

/**
 * The guard's handlers, for whoever wires them into the tab.
 *
 * It returns the handlers rather than registering them itself, because the wiring has to be added and removed in ONE
 * scope (29 Dec 2026, the lifecycle audit): `initStaleBuildGuard` used to add four listeners and return a cleanup that
 * removed them from a nested function, which the audit reads - correctly - as listeners that are never removed, and
 * which was also the real bug: this guard can be initialised more than once in a session and every init stacked
 * another four listeners on `window` that never came off. The component's `useEffect` adds them and returns the
 * cleanup that removes the same four function references, so a remount leaves nothing behind.
 *
 * Null in a dev build, the same rule the service worker registrar follows: a reload costs a rebuild and there is no
 * deploy to be stale against.
 */
export interface StaleBuildGuard {
  /** The due check, throttled: two looks closer together than a minute are the same look. */
  checkIfDue: () => void;
  /** The same check without the throttle, for a page whose old copy costs more than one small request. */
  checkNow: () => void;
  /** A tab coming back into view. */
  onVisibilityChange: () => void;
  /** A route's chunk that failed to load. */
  onError: (event: ErrorEvent) => void;
  /** A rejected dynamic import. */
  onUnhandledRejection: (event: PromiseRejectionEvent) => void;
}

/** The tab's own answers to what the check asks. Null where there is no deploy to be stale against. */
function tabDeps(): StaleBuildDeps | null {
  if (typeof window === "undefined") return null;
  if (process.env.NODE_ENV !== "production") return null;
  return {
    ownBuildId: getBuildId(),
    storage: window.sessionStorage,
    reload: () => window.location.reload(),
    readServedBuildId: async () => {
      const response = await fetch(VERSION_ENDPOINT, { cache: "no-store", headers: { accept: "application/json" } });
      if (!response.ok) return null;
      const body = (await response.json()) as { buildId?: unknown };
      return typeof body?.buildId === "string" ? body.buildId : null;
    },
    isBusy: readerIsBusy,
  };
}

/** How long a press on Buy waits for the build check. Past this the checkout goes on: the server decides the charge. */
export const BUY_CHECK_MS = 1500;

/**
 * Before a payment opens: is this page older than the site? An old page can show an old price, so it is reloaded and
 * the reader sees today's price before paying (31 Dec 2026). True when the page is on its way out and the caller must
 * stop. It does not ask whether the reader is busy, because pressing Buy is what makes them busy.
 */
export async function reloadedBeforePayment(): Promise<boolean> {
  const deps = tabDeps();
  if (!deps) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooSlow = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), BUY_CHECK_MS);
  });
  const outcome = await checkForNewBuild({
    ...deps,
    isBusy: undefined,
    readServedBuildId: () => Promise.race([deps.readServedBuildId(), tooSlow]),
  });
  clearTimeout(timer);
  return outcome === "reloaded";
}

export function createStaleBuildGuard(): StaleBuildGuard | null {
  const deps = tabDeps();
  if (!deps) return null;

  let lastCheckAt = 0;
  const checkIfDue = () => {
    if (document.visibilityState !== "visible") return;
    const now = Date.now();
    if (now - lastCheckAt < CHECK_THROTTLE_MS) return;
    lastCheckAt = now;
    void checkForNewBuild(deps);
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") checkIfDue();
  };

  const onError = (event: ErrorEvent) => {
    if (!CHUNK_FAILURE_PATTERN.test(event?.message ?? "")) return;
    reloadOnceForFailedChunk({ storage: window.sessionStorage, reload: () => window.location.reload() });
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    const reason = event?.reason as { name?: string; message?: string } | undefined;
    const text = `${reason?.name ?? ""} ${reason?.message ?? ""}`;
    if (!CHUNK_FAILURE_PATTERN.test(text)) return;
    reloadOnceForFailedChunk({ storage: window.sessionStorage, reload: () => window.location.reload() });
  };

  const checkNow = () => {
    lastCheckAt = 0;
    checkIfDue();
  };

  return { checkIfDue, checkNow, onVisibilityChange, onError, onUnhandledRejection };
}
