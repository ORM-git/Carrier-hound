"use client";

import { useEffect, useState } from "react";

// `jobs` is absent on every level when the route answers `counts: "none"`: the definition without its snapshot.
export type PillOption = { pill: string; jobs?: number };
export type SectionOption = { section: string; jobs?: number; pills: PillOption[] };
export type CategoryWithSections = { category: string; jobs?: number; sections: SectionOption[] };

type State = {
  categories: CategoryWithSections[];
  loading: boolean;
  /** True only when the route answered with sections and pills, which it does only when the server flag is on. */
  enabled: boolean;
  /**
   * True when the flag is on but the read failed: the route said neither 404 (flag off) nor ok. The flat list is then
   * a fallback, not the feature, and the picker says so once instead of letting the reader read "no sections anywhere".
   */
  degraded: boolean;
};

/**
 * Sections and pills for the job function sheet, from GET /api/jobs/job-functions.
 *
 * The route answers 404 when JOB_FUNCTION_PILL_FILTER_ENABLED is off, and that is not an error: it is the flag
 * saying this surface should show the one-level category list it has always shown. So `enabled` is what the picker
 * branches on, and a failed or slow read leaves the picker exactly as it is today rather than emptying it.
 *
 * One fetch per mount, no filters: the counts are corpus-wide on purpose, because the sheet is a map of the
 * taxonomy rather than a live count of the current page. The feed's own filters narrow the results; a section with
 * nothing behind the reader's filters is still a real section, and hiding it would make the taxonomy jump around as
 * they type.
 */
export function useJobFunctionCatalog(): State {
  const [state, setState] = useState<State>({ categories: [], loading: true, enabled: false, degraded: false });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/jobs/job-functions");
        if (res.status === 404) {
          if (!cancelled) setState({ categories: [], loading: false, enabled: false, degraded: false });
          return;
        }
        const json = (await res.json()) as { ok?: boolean; categories?: CategoryWithSections[] };
        if (!cancelled && json?.ok && Array.isArray(json.categories)) {
          setState({ categories: json.categories, loading: false, enabled: true, degraded: false });
          return;
        }
      } catch {
        // Fall through: no sections, categories only.
      }
      // The flag is on (no 404) and the read still failed: that is degraded, and the picker says so.
      if (!cancelled) setState({ categories: [], loading: false, enabled: false, degraded: true });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
