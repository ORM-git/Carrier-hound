"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchJsonShared } from "@/lib/jobs/sharedJsonFetch";

export type CategoryOption = { id: string; label: string; count: number };

type CatalogState = {
  options: CategoryOption[];
  loading: boolean;
  /** The count could not be read and there is nothing to show: the surface says so rather than offering a list that may lie. */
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
 *
 * Owner, 13 Dec: no error state on the signed-in path. One failed read of this list used to empty a role picker the
 * reader was already using, and it stayed empty until they changed a filter - an empty-but-broken answer to a
 * question the surface had already answered. Now a failed read is retried once, and a read that still fails keeps
 * the list that is already on screen; `degraded` is only ever true when there is nothing to show at all.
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

    const url = `/api/jobs/categories${key ? `?${key}` : ""}`;
    // Shared in flight: the phone panel, the desktop drawer and the function picker all mount this hook, and each
    // used to issue its own identical GET at the same moment.
    const read = () =>
      fetchJsonShared<{ categories?: CategoryOption[]; degraded?: boolean; approximate?: boolean }>(url, {
        headers: { accept: "application/json" },
      });

    read()
      // One retry: the failure this covers is a blip (a dropped socket, a gateway answer, an edge cold start), and a
      // single one used to empty the picker for the whole session.
      .catch(() => read())
      .then((body: { categories?: CategoryOption[]; degraded?: boolean; approximate?: boolean }) => {
        if (cancelled) return;
        const answered = Array.isArray(body.categories) ? body.categories : [];
        // A degraded answer carries no counts at all, so it is not an answer about which categories exist: keep the
        // list already on screen instead of replacing it with nothing. A healthy empty answer is still taken as-is -
        // under these filters there is no category, and offering a stale one would be a dead end.
        setState((prev) => {
          const keepPrevious = Boolean(body.degraded) && prev.options.length > 0;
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
    };
  }, [countryCode, jobType]);

  return useMemo(() => state, [state]);
}
