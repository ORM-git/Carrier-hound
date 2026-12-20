"use client";

import { useEffect, useState } from "react";

export type PillOption = { pill: string; jobs: number };
export type SectionOption = { section: string; jobs: number; pills: PillOption[] };
export type CategoryWithSections = { category: string; jobs: number; sections: SectionOption[] };

type State = {
  categories: CategoryWithSections[];
  loading: boolean;
  /** True only when the route answered with sections and pills, which it does only when the server flag is on. */
  enabled: boolean;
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
  const [state, setState] = useState<State>({ categories: [], loading: true, enabled: false });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/jobs/job-functions");
        if (res.status === 404) {
          if (!cancelled) setState({ categories: [], loading: false, enabled: false });
          return;
        }
        const json = (await res.json()) as { ok?: boolean; categories?: CategoryWithSections[] };
        if (!cancelled && json?.ok && Array.isArray(json.categories)) {
          setState({ categories: json.categories, loading: false, enabled: true });
          return;
        }
      } catch {
        // Fall through: no sections, categories only.
      }
      if (!cancelled) setState({ categories: [], loading: false, enabled: false });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
