"use client";

import { useEffect, useMemo, useRef, useState } from "react";

export type CategoryOption = { id: string; label: string; count: number };

type CatalogState = {
  options: CategoryOption[];
  loading: boolean;
  /** The count could not be read: the surface offers no category rather than a hand-kept list that may not match. */
  degraded: boolean;
  /** The count was a truncated scan, so it is a floor rather than a total. */
  approximate: boolean;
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
 */

/** Answers already fetched, by query string. The sheet and the drawer share one list, so a second mount costs nothing. */
const loaded = new Map<string, CatalogState>();
/** A fetch already on its way, so two surfaces mounting together do not ask twice. */
const inflight = new Map<string, Promise<CatalogState>>();

const FAILED: CatalogState = { options: [], loading: false, degraded: true, approximate: false };

/**
 * Fetch after the browser is idle, not during the feed's own first paint.
 *
 * This hook runs as soon as /jobs mounts (the phone sheet is always mounted, closed), so fetching on the spot would
 * put a second request beside the feed's own. The list is worth having before a reader opens a filter panel, and it
 * is worth nothing if it slows the feed down to get it.
 */
function whenIdle(run: () => void): () => void {
  const idle = (globalThis as any).requestIdleCallback as
    | ((cb: () => void, opts?: { timeout: number }) => number)
    | undefined;
  if (typeof idle === "function") {
    const id = idle(run, { timeout: 1200 });
    return () => (globalThis as any).cancelIdleCallback?.(id);
  }
  const timer = setTimeout(run, 250);
  return () => clearTimeout(timer);
}

function fetchCatalog(key: string): Promise<CatalogState> {
  const running = inflight.get(key);
  if (running) return running;
  const request = fetch(`/api/jobs/categories${key ? `?${key}` : ""}`, { headers: { accept: "application/json" } })
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
    .then((body: { categories?: CategoryOption[]; degraded?: boolean; approximate?: boolean }) => {
      const next: CatalogState = {
        options: Array.isArray(body.categories) ? body.categories : [],
        loading: false,
        degraded: Boolean(body.degraded),
        approximate: Boolean(body.approximate),
      };
      // A failed read is not remembered: the next surface to ask tries again rather than inheriting the failure.
      if (!next.degraded) loaded.set(key, next);
      return next;
    })
    .catch(() => FAILED)
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, request);
  return request;
}

export function useCategoryCatalog(filters: { countryCode?: string | null; jobType?: string | null } = {}): CatalogState {
  const countryCode = (filters.countryCode || "").trim();
  const jobType = (filters.jobType || "").trim();
  const key = useMemo(() => {
    const params = new URLSearchParams();
    if (countryCode) params.set("countryCode", countryCode);
    if (jobType) params.set("jobType", jobType);
    return params.toString();
  }, [countryCode, jobType]);

  const warm = loaded.get(key);
  const [state, setState] = useState<CatalogState>(warm ?? { options: [], loading: true, degraded: false, approximate: false });
  // null, not "": an unfiltered first run has an empty query string, and an empty-string sentinel would make that
  // first fetch look like a repeat and never happen.
  const lastKey = useRef<string | null>(warm ? key : null);

  useEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    const cached = loaded.get(key);
    if (cached) {
      setState(cached);
      return;
    }
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true }));
    const cancel = whenIdle(() => {
      if (cancelled) return;
      void fetchCatalog(key).then((next) => {
        if (!cancelled) setState(next);
      });
    });
    return () => {
      cancelled = true;
      cancel();
    };
  }, [key]);

  return useMemo(() => state, [state]);
}
