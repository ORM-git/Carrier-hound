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
export function useCategoryCatalog(filters: { countryCode?: string | null; jobType?: string | null } = {}): CatalogState {
  const countryCode = (filters.countryCode || "").trim();
  const jobType = (filters.jobType || "").trim();
  const [state, setState] = useState<CatalogState>({ options: [], loading: true, degraded: false, approximate: false });
  // null, not "": an unfiltered first run has an empty query string, and an empty-string sentinel would make that
  // first fetch look like a repeat and never happen.
  const lastKey = useRef<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams();
    if (countryCode) params.set("countryCode", countryCode);
    if (jobType) params.set("jobType", jobType);
    const key = params.toString();
    if (key === lastKey.current) return;
    lastKey.current = key;

    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true }));
    fetch(`/api/jobs/categories${key ? `?${key}` : ""}`, { headers: { accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((body: { categories?: CategoryOption[]; degraded?: boolean; approximate?: boolean }) => {
        if (cancelled) return;
        setState({
          options: Array.isArray(body.categories) ? body.categories : [],
          loading: false,
          degraded: Boolean(body.degraded),
          approximate: Boolean(body.approximate),
        });
      })
      .catch(() => {
        if (cancelled) return;
        // A failed fetch is the same state as an unreadable count: offer nothing rather than a list that may lie.
        setState({ options: [], loading: false, degraded: true, approximate: false });
      });
    return () => {
      cancelled = true;
    };
  }, [countryCode, jobType]);

  return useMemo(() => state, [state]);
}
