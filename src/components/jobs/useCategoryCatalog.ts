"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchJsonShared } from "@/lib/jobs/sharedJsonFetch";

export type CategoryOption = { id: string; label: string; count: number };

/**
 * How long the hook waits before asking again when the answer was "the counts failed, so here is no list".
 *
 * Owner, 23:19 tonight: a first /demo load showed "Categories are unavailable right now." while the same request
 * answered in 1ms, and a reload a minute later listed all nineteen. The 1ms is the tell - the route answers a failed
 * count read immediately and deliberately stores nothing, so the next read is a fresh one and it succeeded. The
 * picker is the funnel's first interactive step now, so a blip there is a dead screen at the worst moment.
 */
const DEGRADED_RETRY_MS = 700;

type CatalogState = {
  options: CategoryOption[];
  loading: boolean;
  /** The count could not be read and there is nothing to show: the surface says so rather than offering a list that may lie. */
  degraded: boolean;
  /** The count was a truncated scan, so it is a floor rather than a total. */
  approximate: boolean;
  /**
   * Ask again, after the surface has told the reader the list could not be read.
   *
   * Owner's screenshot, 20 Dec: a first /demo load showed "Categories are unavailable right now." on the funnel's
   * first interactive step, with nothing to press. The route answers that shape when its count read fails - a moment,
   * not a fact - and the hook retried once, 700ms later, and then stopped for the rest of the session. A dead end on
   * the first step of the funnel is worse than a list that is briefly wrong, so the reader gets the one action that
   * costs nothing: ask again.
   */
  retry: () => void;
};

/**
 * The category list, fetched from the one source the data feeds (GET /api/jobs/categories).
 *
 * Owner report, 12 Dec: the desktop drawer offered 18 categories with no Data, the phone panel a different 18, and
 * the feed's own top card was tagged Data. Two hand-kept lists had drifted from the data and from each other. Both
 * surfaces read this hook now, so a category exists when the data says it exists and carries the data's own label.
 *
 * The fetch is keyed on the reader's filters, because the list must describe the set the feed would return: a
 * category with nothing behind the current filters would be a dead end.
 *
 * Owner, 13 Dec: no error state on the signed-in path. One failed read of this list used to empty a role picker the
 * reader was already using, and it stayed empty until they changed a filter - an empty-but-broken answer to a
 * question the surface had already answered. Now a failed read is retried once, and a read that still fails keeps
 * the list that is already on screen; `degraded` is only ever true when there is nothing to show at all.
 */
export function useCategoryCatalog(filters: { countryCode?: string | null; jobType?: string | null } = {}): CatalogState {
  const countryCode = (filters.countryCode || "").trim();
  const jobType = (filters.jobType || "").trim();
  const [state, setState] = useState<Omit<CatalogState, "retry">>({ options: [], loading: true, degraded: false, approximate: false });
  // Bumped by retry(). It is part of the fetch key below, so an explicit retry is never swallowed by the "same
  // filters, same request" guard the effect uses to avoid refetching on every render.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  // null, not "": an unfiltered first run has an empty query string, and an empty-string sentinel would make that
  // first fetch look like a repeat and never happen.
  const lastKey = useRef<string | null>(null);
  // How many options are on screen right now. A degraded answer must not empty a list the reader is already using,
  // so the retry below is only for the case where there is nothing to keep.
  const shownCount = useRef(0);

  useEffect(() => {
    const params = new URLSearchParams();
    if (countryCode) params.set("countryCode", countryCode);
    if (jobType) params.set("jobType", jobType);
    const key = `${params.toString()}|${attempt}`;
    if (key === lastKey.current) return;
    lastKey.current = key;

    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true }));

    const url = `/api/jobs/categories${key ? `?${key}` : ""}`;
    // Shared in flight: the phone panel, the desktop drawer and the function picker all mount this hook, and each
    // used to issue its own identical GET at the same moment.
    const read = () =>
      fetchJsonShared<{ categories?: CategoryOption[]; degraded?: boolean; approximate?: boolean }>(url, {
        headers: { accept: "application/json" },
      });

    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    /** A "no list, the counts failed" answer: a failed read dressed as a successful one. */
    const isDegradedEmpty = (body: { categories?: CategoryOption[]; degraded?: boolean }) =>
      Boolean(body?.degraded) && !(Array.isArray(body?.categories) && body.categories.length > 0);

    read()
      // One retry: the failure this covers is a blip (a dropped socket, a gateway answer, an edge cold start), and a
      // single one used to empty the picker for the whole session.
      .catch(() => read())
      .then((body: { categories?: CategoryOption[]; degraded?: boolean; approximate?: boolean }) => {
        if (cancelled) return;
        // A degraded answer is retried too, and the list keeps saying it is loading while it does. The route answers
        // this shape when the count read fails, which is a moment, not a fact about the data - and the picker is the
        // one surface where "nothing to click" is the whole screen.
        if (isDegradedEmpty(body) && shownCount.current === 0) {
          retryTimer = setTimeout(() => {
            if (cancelled) return;
            read()
              .then((again: { categories?: CategoryOption[]; degraded?: boolean; approximate?: boolean }) => {
                if (cancelled) return;
                if (isDegradedEmpty(again)) {
                  // Twice is a real answer: nothing to show, and the surface says so rather than offering a list it
                  // cannot back.
                  setState({ options: [], loading: false, degraded: true, approximate: false });
                  return;
                }
                const answeredAgain = Array.isArray(again.categories) ? again.categories : [];
                shownCount.current = answeredAgain.length;
                setState({ options: answeredAgain, loading: false, degraded: false, approximate: Boolean(again.approximate) });
              })
              .catch(() => {
                if (cancelled) return;
                setState({ options: [], loading: false, degraded: true, approximate: false });
              });
          }, DEGRADED_RETRY_MS);
          return;
        }
        const answered = Array.isArray(body.categories) ? body.categories : [];
        // A degraded answer carries no counts at all, so it is not an answer about which categories exist: keep the
        // list already on screen instead of replacing it with nothing. A healthy empty answer is still taken as-is -
        // under these filters there is no category, and offering a stale one would be a dead end.
        setState((prev) => {
          const keepPrevious = Boolean(body.degraded) && prev.options.length > 0;
          shownCount.current = keepPrevious ? prev.options.length : answered.length;
          return {
            options: keepPrevious ? prev.options : answered,
            loading: false,
            degraded: Boolean(body.degraded) && !keepPrevious,
            approximate: keepPrevious ? prev.approximate : Boolean(body.approximate),
          };
        });
      })
      .catch(() => {
        if (cancelled) return;
        // Nothing to show is the only case that reads as unavailable; a list already on screen stays usable.
        setState((prev) => ({
          options: prev.options,
          loading: false,
          degraded: prev.options.length === 0,
          approximate: prev.approximate,
        }));
      });
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [countryCode, jobType, attempt]);

  return useMemo(() => ({ ...state, retry }), [state, retry]);
}
