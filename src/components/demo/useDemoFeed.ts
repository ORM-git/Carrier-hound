"use client";

/**
 * The demo's own rows, minted by the demo session and read from the demo routes.
 *
 * Owner, 14 Dec: during the five follow-up steps the guest sees the whole card unblocked. That data cannot come from
 * the guest feed - the feed withholds location and salary from every guest - so the server exposes a scoped demo read
 * behind NEXT_PUBLIC_GUEST_DEMO_ENABLED: a session names ten job ids for one category for fifteen minutes, and only those
 * rows are served unmasked.
 *
 * The two phases read different amounts on purpose:
 *   tour          GET /api/jobs/demo?token=...            the ten rows, every card open
 *   post_pricing  GET /api/jobs/demo?token=...&id=<top>   the single row left open; the rest of the page is the
 *                                                          normal masked guest feed
 * Reading the ten again after the pricing return would hand a guest the whole unlocked set a second time, which is
 * exactly the state the funnel exists to end.
 *
 * While NEXT_PUBLIC_GUEST_DEMO_ENABLED is off both routes answer 404. That is not an error state here: the funnel ships dark and
 * reports `unavailable`, and the caller falls back to the sign-up path the landing CTA used before the demo existed.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveJob } from "@/lib/jobs/service";
import type { DemoPhase } from "@/lib/demo/demoFunnel";
import { DEMO_DEFAULT_CATEGORY } from "@/lib/demo/demoWindow";
import { createClient } from "@/lib/supabase/client";
import { markPostOnboardingDemoSeen } from "@/lib/demo/postOnboardingDemo";

/**
 * `unavailable` is the funnel being dark (the flag off: 404 not_found, and nothing else - see isDemoOff) - the one
 * failure that sends a guest to the sign-up path. The rest are named so a mismatch can never masquerade as "the demo is off": `empty` is a category with
 * no active rows, `rate_limited` is the mint limit, `error` is anything else. The page returns a guest to the category
 * step for those, never to sign-up.
 */
export type DemoFeedStatus = "idle" | "loading" | "ready" | "empty" | "rate_limited" | "unavailable" | "signed_in" | "error";

export interface DemoFeed {
  /** The ten rows the tour renders. Empty outside the tour phase. */
  rows: LiveJob[];
  /** The one row the post-pricing state leaves open. Null outside that phase. */
  topRow: LiveJob | null;
  /** Only "unavailable" means the funnel is dark; see DemoFeedStatus for what the other failures mean. */
  status: DemoFeedStatus;
  /**
   * Whether the server said there are more rows after the ones held (owner, 19 Dec: the demo's list must not end).
   *
   * The sample's own page answers `corpus: true`, so this is true from the first page of a tour. It goes false only
   * when the server says so - a read that found nothing left, or a refusal that is not worth retrying - never because
   * a page happened to be short.
   */
  hasMore: boolean;
  /** True while the next page is in flight, so the list can say it is loading without replacing what it has. */
  loadingMore: boolean;
  /**
   * The server refused the next page (a 429), so the walk is over for now - and that is NOT the end of the list.
   *
   * Main, 19 Dec, from the live walk: a refusal was treated as "the list is finished", so the tail disappeared with no
   * word, the "Loading more jobs..." line stayed behind, and the reader was left on a page that looked broken. Rows
   * already served stay; the caller says plainly that more needs an account, and there is no automatic retry - retrying
   * into a rate limit is a loop.
   */
  refused: boolean;
  /**
   * The server stopped a page short of its own read wall and said so (31 Dec 2026).
   *
   * The rows it already had are on screen and `hasMore` stays true, so this is neither a refusal nor an end: it is the
   * one line the list prints so a partial page does not read as the end of the demo. Set only by the demo read's own
   * `degraded: "read-timeout"` answer.
   */
  cutShort: boolean;
  /** Appends the next page. Safe to call while one is in flight (it does nothing) and from a scroll sentinel. */
  loadMore: () => void;
  /** Retry after a refusal, for the category step's fallback path. */
  retry: () => void;
  /**
   * Seconds the demo asked the guest to wait, when the server said so. Null in every other state, and null on a 429
   * that carried no retryAfter - the notice then falls back to a vaguer line rather than inventing a wait.
   */
  retryAfterSeconds: number | null;
}

/**
 * The line the category step shows when the demo's budget refused the pick.
 *
 * Live, 14 Dec: the refusal arrives around 590 seconds in. The guest stays on the demo - a rate limit is "come back in
 * a moment", never "the demo is off" - so the line has to say how long, and the server already knows. "A few minutes"
 * against a ten-minute wait is the kind of copy that makes a reader think the thing is broken.
 */
export function rateLimitedNotice(retryAfterSeconds: number | null, tail: string = ", or pick another category."): string {
  if (!retryAfterSeconds || !Number.isFinite(retryAfterSeconds)) {
    return `That is a lot of demo starts in a row. Try again in a few minutes${tail}`;
  }
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `That is a lot of demo starts in a row. Try again in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}${tail}`;
}

/** The wait a 429 carried, in whole seconds, or null when it did not say. */
function readRetryAfter(payload: unknown): number | null {
  const value = asRecord(payload)?.retryAfter;
  return typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.ceil(value)) : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * The one answer that means the demo is switched off: a 404 whose body says `not_found` (row 269, 1 Jan 2027).
 *
 * The page sends a guest to sign-up on this and on nothing else. A dropped connection, a 5xx, an expired token or a 404
 * that some other layer wrote used to land here too, so a reader was asked to sign up because of a network blip.
 */
function isDemoOff(status: number, payload: unknown): boolean {
  return status === 404 && asRecord(payload)?.error === "not_found";
}

/** How long the first load waits before its one automatic retry. Long enough for a dropped connection to come back. */
export const DEMO_RETRY_DELAY_MS = 800;

/**
 * One demo request, asked a second time when the first answer was a 5xx or never arrived (row 269, 1 Jan 2027).
 *
 * The mint answers 503 `retryable` when it misses its own deadline, and pressing Try again then worked in 747ms - so
 * the page presses it once itself. Once only: a 4xx is an answer, a 429 must never be retried into, and a second
 * failure is shown to the reader with the button. Null means the effect was cancelled while it waited.
 */
async function fetchDemoWithOneRetry(
  url: string,
  init: () => Promise<RequestInit>,
  cancelled: () => boolean
): Promise<Response | null> {
  try {
    const first = await fetch(url, await init());
    if (first.status < 500) return first;
  } catch {
    // The request never got an answer. The second attempt below decides what the reader sees.
  }
  if (cancelled()) return null;
  await new Promise<void>((resolve) => setTimeout(resolve, DEMO_RETRY_DELAY_MS));
  if (cancelled()) return null;
  return fetch(url, await init());
}

/** The session answers with a token and the ids it names. Both are tolerated under the usual key spellings. */
export function readDemoSession(payload: unknown): { token: string; ids: string[] } | null {
  const record = asRecord(payload);
  if (!record) return null;
  const token = [record.token, record.accessToken, record.access_token].find((v) => typeof v === "string" && v);
  if (typeof token !== "string") return null;
  const rawIds = record.ids ?? record.jobIds ?? record.job_ids;
  const ids = Array.isArray(rawIds) ? rawIds.filter((id): id is string => typeof id === "string" && Boolean(id)) : [];
  return { token, ids };
}

/**
 * The caller's own bearer token, or no header at all.
 *
 * Main, 15 Dec, on the live measurement: the demo routes personalize on the Authorization header, and this hook used to
 * rely on the session cookie being read server-side instead. On build 8d8457b756d7 the mint answered the page as a
 * guest - it signed only the six ids the page already had instead of the reader's padded ten - and the tour then ran
 * over six unscored feed rows, four steps instead of five. The same mint with the token returned ten. A client that
 * sends the same credential to every route cannot drift from one route to the next, so it is sent here too.
 *
 * No session is a normal case (the guest funnel): the header is simply absent and the route answers as a guest.
 */
async function demoAuthHeaders(): Promise<Record<string, string>> {
  try {
    const { data } = await createClient().auth.getSession();
    const token = data?.session?.access_token;
    return typeof token === "string" && token ? { authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

/**
 * The row payload: a bare array, or the array under the usual list keys.
 *
 * `score` is the demo route's own number, produced against the sample profile held server-side. It is lifted onto
 * `matchScore`, which is where the card reads a server score from, and it is the only thing about that profile that
 * ever reaches the browser.
 */
export function readDemoRows(payload: unknown): LiveJob[] {
  const list = (() => {
    if (Array.isArray(payload)) return payload;
    const record = asRecord(payload);
    if (!record) return [];
    for (const key of ["jobs", "rows", "data", "results"] as const) {
      const value = record[key];
      if (Array.isArray(value)) return value;
    }
    return [];
  })();
  return (list as Array<LiveJob & { score?: number | null; logo?: string | null }>).map((row) => {
    const score = typeof row?.score === "number" && Number.isFinite(row.score) ? row.score : null;
    // The demo route names the hosted logo "logo" (logo_url in the table); the card reads "logoUrl" on every other row.
    // Lifting it here is the same job the score lift does, and it is why the ten rendered letter tiles while the feed
    // showed real marks (measured on live, 15 Dec, careermonke demo 1247: the row carried a hosted logo).
    const logo = typeof row?.logo === "string" && row.logo.trim() ? row.logo.trim() : null;
    if (score === null && !logo) return row;
    const next: LiveJob = { ...row };
    if (score !== null) next.matchScore = score;
    if (logo && !next.logoUrl) next.logoUrl = logo;
    return next;
  });
}

export function useDemoFeed(input: {
  category: string;
  phase: DemoPhase | null;
  enabled: boolean;
  /**
   * The reader's own rows, best first, when the demo is theirs (owner, 15 Dec: the demo runs after sign-up and
   * onboarding, over their top ten). The route prefers rows with a real logo out of these plus its own wider window;
   * it never trusts the list itself, so a forged id still has to be an active, visible job.
   */
  ids?: string[];
  /** The reader's own id, when the demo is theirs: the tour records itself as seen the moment its rows exist. */
  userId?: string | null;
}): DemoFeed {
  const { category, phase, enabled } = input;
  const idsKey = (input.ids ?? []).join(",");
  const [rows, setRows] = useState<LiveJob[]>([]);
  const [topRow, setTopRow] = useState<LiveJob | null>(null);
  const [status, setStatus] = useState<DemoFeedStatus>("idle");
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refused, setRefused] = useState(false);
  /**
   * The server stopped a page short of its own read wall and said so (31 Dec 2026). The rows it had are on screen; this
   * is the one line that stops them reading as the end of the list, which is the failure the wall trades against.
   */
  const [cutShort, setCutShort] = useState(false);
  // The token outlives the phase change: the post-pricing read has to name the same ten the tour showed.
  const sessionRef = useRef<{ key: string; token: string; ids: string[] } | null>(null);
  // The page position the server handed back, and a guard so a second request cannot start from a stale cursor.
  const cursorRef = useRef<string | null>(null);
  const loadingMoreRef = useRef(false);
  /** Which category the rows on screen belong to, so a change can clear them before the new walk starts. */
  const lastSessionKeyRef = useRef<string | null>(null);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  /**
   * The next page, appended.
   *
   * Owner, 19 Dec: "List khatam nhi honi chyiye". The rows the tour already holds stay where they are and the new ones
   * go under them - a page that replaced the list would jump the reader back to the top mid-scroll, which is the
   * behaviour this is here to avoid. The cursor the server hands back is the position; the first corpus page carries
   * none, which is what `corpus=1` asks for.
   *
   * A refusal ends the walk rather than the list: `hasMore` goes false and what is on screen stays. That includes the
   * rate limit, and the reader is not told about it: a retry button on a rate limit invites a loop - the press that hit
   * the limit is the press that would hit it again - so the walk simply stops, with the rows already served still on
   * screen. A spinner that never resolves is the failure this avoids; a visible "try again" that cannot work is the
   * other one, and the walk ending is the honest outcome of the server saying no.
   */
  const loadMore = useCallback(() => {
    const session = sessionRef.current;
    if (!session || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    (async () => {
      const cursor = cursorRef.current;
      const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "&corpus=1";
      const res = await fetch(`/api/jobs/demo?token=${encodeURIComponent(session.token)}${query}`, {
        headers: { ...(await demoAuthHeaders()), accept: "application/json" },
      });
      if (!res.ok) {
        // A refusal is not an end. The rows stay, the walk stops, and the caller is told why - 429 is the rate limit,
        // and anything else is a failure worth the same plain sentence rather than a spinner that never resolves.
        setRefused(true);
        setHasMore(false);
        return;
      }
      const payload = await res.json().catch(() => null);
      const next = readDemoRows(payload);
      const record = asRecord(payload);
      if (record?.degraded === "read-timeout") setCutShort(true);
      const nextCursor = typeof record?.nextCursor === "string" && record.nextCursor ? record.nextCursor : null;
      cursorRef.current = nextCursor;
      if (next.length) {
        setRows((held) => {
          // A row the list already shows is not shown twice: the cursor is a position, and a page that repeated one
          // would be a duplicated card under a reader's thumb.
          const seen = new Set(held.map((row) => row.id));
          return [...held, ...next.filter((row) => !seen.has(row.id))];
        });
      }
      setHasMore(record?.hasMore === true && Boolean(nextCursor));
    })()
      .catch(() => setHasMore(false))
      .finally(() => {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      });
  }, []);

  useEffect(() => {
    if (!enabled || phase === "category") {
      setStatus("idle");
      return;
    }
    let cancelled = false;
    // A different category is a different list. Rows, cursor and refusal all belong to the walk that produced them, so a
    // change resets them before anything else: a walk that ended in a refusal must not leave the previous category's
    // cards under the new URL, labelled with the chip the reader just picked (main, 19 Dec, from the live walk).
    const nextSessionKey = `${category}|${idsKey}`;
    if (lastSessionKeyRef.current !== nextSessionKey) {
      lastSessionKeyRef.current = nextSessionKey;
      setRows([]);
      setTopRow(null);
      cursorRef.current = null;
      setHasMore(false);
      setRefused(false);
    }
    setStatus("loading");
    setRetryAfterSeconds(null);

    const setStatusSafe = (next: DemoFeedStatus) => {
      if (cancelled) return;
      setStatus(next);
      setRows([]);
      setTopRow(null);
      cursorRef.current = null;
      setHasMore(false);
      setRefused(false);
    };

    /**
     * A read that did not come back with rows. Only the demo being off sends a guest to sign-up; everything else stays
     * on the demo with the line and its Try again.
     */
    const failRead = (status: number, payload: unknown) => {
      if (cancelled) return;
      // A refused token is refused every time, so Try again has to mint a new one rather than send it again.
      if (status === 401) sessionRef.current = null;
      if (isDemoOff(status, payload)) return setStatusSafe("unavailable");
      if (status === 404 && asRecord(payload)?.error === "no_demo_jobs") return setStatusSafe("empty");
      return setStatusSafe("error");
    };
    const wasCancelled = () => cancelled;

    (async () => {
      // The key is the category the session will actually tour, not the one this render happens to carry: an absent
      // category and the route's own default are the same request, so they must be the same key. Without this a guest
      // arriving with no category minted once for "" and again when the default settled - the same ten ids, twice,
      // 1.33-1.70s of it discarded (measured 20 Dec). A real pick still changes the key and still re-mints.
      const sessionKey = `${category || DEMO_DEFAULT_CATEGORY}|${idsKey}`;
      let session = sessionRef.current;
      if (!session || session.key !== sessionKey) {
        // The value minted is the value the session route queries: the catalog id, exactly as the feed's own filter
        // takes it. Normalising it here ("engineering" -> "software") is what broke the first click on 14 Dec - the
        // route queried a category no row carries and answered 404. The score side resolves the same id to its sample
        // profile on its own, so nothing needs translating on the way out.
        const res = await fetchDemoWithOneRetry("/api/jobs/demo/session", async () => ({
          method: "POST",
          headers: { ...(await demoAuthHeaders()), "content-type": "application/json", accept: "application/json" },
          // Owner, 15 Dec: there is no category to send any more. The route picks the ten itself and signs them into
          // the token, so an empty body is the normal request; a category is still sent when an older link names one.
          body: JSON.stringify(idsKey ? { ids: idsKey.split(",") } : category ? { category } : {}),
        }), wasCancelled);
        if (!res) return;
        if (!res.ok) {
          const payload = await res.json().catch(() => null);
          const code = asRecord(payload)?.error;
          if (res.status === 429) {
            // Keep the guest on the demo and say the real wait: a 429 is never "the demo is off".
            setStatusSafe("rate_limited");
            setRetryAfterSeconds(readRetryAfter(payload));
            return;
          }
          // 404 not_found is the flag off; 401 is a signed-in reader, which is a different state and must not be
          // mistaken for it. Owner, 15 Dec: the two used to collapse into "unavailable", and the page's fallback for
          // that pushed /signup - so a signed-in reader was shown the "Join Career Monke free" sheet. The server
          // saying "you have a session" is the one thing that can settle this without racing the client's own
          // session read.
          if (res.status === 401) return setStatusSafe("signed_in");
          if (isDemoOff(res.status, payload)) return setStatusSafe("unavailable");
          if (code === "no_demo_jobs") return setStatusSafe("empty");
          return setStatusSafe("error");
        }
        const parsed = readDemoSession(await res.json().catch(() => null));
        if (!parsed) return setStatusSafe("error");
        session = { key: sessionKey, ...parsed };
        sessionRef.current = session;
      }
      if (cancelled) return;

      if (phase === "tour") {
        const res = await fetchDemoWithOneRetry(`/api/jobs/demo?token=${encodeURIComponent(session.token)}`, async () => ({
          headers: { ...(await demoAuthHeaders()), accept: "application/json" },
        }), wasCancelled);
        if (!res) return;
        if (res.status === 429) {
          // The budget is spent (see DEMO_USED_SESSION_* in the read route): the guest stays on the demo with the wait.
          const payload = await res.json().catch(() => null);
          setStatusSafe("rate_limited");
          setRetryAfterSeconds(readRetryAfter(payload));
          return;
        }
        if (!res.ok) return failRead(res.status, await res.json().catch(() => null));
        const payload = await res.json().catch(() => null);
        const list = readDemoRows(payload);
        // The first corpus page can be cut by the same read wall as any other: the rows it has are served, and the line
        // below the list says the walk stopped short rather than ended.
        if (asRecord(payload)?.degraded === "read-timeout") setCutShort(true);
        if (!list.length) return setStatusSafe("empty");
        if (cancelled) return;
        setRows(list);
        setTopRow(null);
        // Owner, 20 Dec (via main): the post-onboarding tour records itself as seen the moment its rows are produced,
        // not only when the reader completes or dismisses it. Before this the mark was written in two client events
        // only, so a reader who loaded /jobs and left left no record - and because this tour's rows outrank the feed
        // they never saw their own jobs either: load, demo session, demo rows, no mark, reload, demo again. `ids` is
        // what makes this the post-onboarding tour and not the guest one, and the rows are already in hand here, so a
        // failed read above marks nobody.
        if (idsKey && input.userId) markPostOnboardingDemoSeen(input.userId);
        // The sample's page says the list continues; the cursor is the first corpus page, which carries none.
        cursorRef.current = null;
        setHasMore(asRecord(payload)?.corpus === true);
        // A fresh first page is a fresh walk: a refusal from an earlier one must not leave its sentence beside this list.
        setRefused(false);
        setStatus("ready");
        return;
      }

      // post_pricing: exactly one unmasked row, the top of the set the session named.
      const topId = session.ids[0];
      if (!topId) return setStatusSafe("error");
      const res = await fetchDemoWithOneRetry(
        `/api/jobs/demo?token=${encodeURIComponent(session.token)}&id=${encodeURIComponent(topId)}`,
        async () => ({ headers: { ...(await demoAuthHeaders()), accept: "application/json" } }),
        wasCancelled
      );
      if (!res) return;
      if (res.status === 429) {
        const payload = await res.json().catch(() => null);
        setStatusSafe("rate_limited");
        setRetryAfterSeconds(readRetryAfter(payload));
        return;
      }
      if (!res.ok) return failRead(res.status, await res.json().catch(() => null));
      const payload = await res.json().catch(() => null);
      const single = readDemoRows(payload)[0] ?? null;
      if (!single) return setStatusSafe("error");
      if (cancelled) return;
      setTopRow(single);
      setRows([]);
      setStatus("ready");
    })().catch(() => setStatusSafe("error"));

    return () => {
      cancelled = true;
    };
    // `input.userId` belongs here: it is undefined on the first render and arrives when the session resolves, so an
    // effect that reads it without depending on it never re-runs for a reader whose session lands a beat late - the
    // mark would not be written and that reader would get the tour again on the next load. The write is a
    // localStorage set, so re-running when it arrives is idempotent rather than a second mark.
  }, [enabled, category, phase, attempt, idsKey, input.userId]);

  return { rows, topRow, status, retry, retryAfterSeconds, hasMore, loadingMore, refused, cutShort, loadMore };
}
