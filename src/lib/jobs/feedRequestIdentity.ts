/**
 * What a feed request actually asks for, once the reader's explicit choice and their saved row are resolved.
 *
 * Owner, 11 Dec: on /jobs?category=product with saved Country IN the bar rendered "Country (saved): IN" while
 * the request went out global. The saved values reach the request through `preferences`, and the page's query
 * key carried only the preferences version, so a saved row with no updatedAt left the key unchanged and the
 * global answer stayed on screen under a chip that said IN.
 *
 * The pool read and the page's key both call this, so they cannot drift: there is one expression for "what
 * country and job types does this request use", not two that happen to agree.
 */
import { savedOrExplicit } from "@/lib/preferences/savedValueOverride";

export interface FeedRequestIdentity {
  /** The country the request will filter on, "" when there is none. */
  country: string;
  /** The job types the request will filter on, comma-joined, "" when there are none. */
  jobTypes: string;
  /** The work model the request will filter on, "" when there is none. */
  workModel: string;
}

type SavedShape = {
  countryCode?: string | null;
  country?: string | null;
  employmentTypes?: string[] | null;
  remotePreference?: string | null;
} | null | undefined;

/** The same three expressions the pool uses, in one place. */
export function feedRequestIdentity(
  explicit: { countryCode?: string | null; jobType?: string | null; workModel?: string | null },
  saved: SavedShape
): FeedRequestIdentity {
  return {
    country: savedOrExplicit(explicit.countryCode, saved?.countryCode || saved?.country || ""),
    jobTypes: savedOrExplicit(explicit.jobType, (saved?.employmentTypes || []).join(",")),
    workModel: savedOrExplicit(explicit.workModel, saved?.remotePreference || ""),
  };
}
