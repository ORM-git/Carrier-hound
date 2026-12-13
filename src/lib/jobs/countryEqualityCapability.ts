/**
 * The server's country equality rule, read once per page load.
 *
 * The route resolves CM_COUNTRY_EQUALITY_ONLY from the deployment env (cfEnv). The signed-in feed's
 * client-side jobs_public pool used to resolve the same flag with countryEqualityOnly() inside a
 * "use client" bundle, where process.env cannot see a deployment flag: the two agreed only while the
 * flag was off, and the day it was switched on the route would go strict while the pool kept the
 * location-text clause. The server publishes its answer at /api/jobs/capabilities; this reads it.
 *
 * null means "the server did not tell us" (offline, non-2xx, old build). Callers pass undefined in that
 * case, which keeps the previous local read rather than inventing a value.
 */
import { fetchJsonShared } from "./sharedJsonFetch";

let cached: Promise<boolean | null> | null = null;

export function countryEqualityFromCapabilities(): Promise<boolean | null> {
  if (cached) return cached;
  cached = (async (): Promise<boolean | null> => {
    try {
      if (typeof fetch !== "function") return null;
      const json = await fetchJsonShared<any>("/api/jobs/capabilities", { cache: "no-store" });
      return typeof json?.countryEqualityOnly === "boolean" ? json.countryEqualityOnly : null;
    } catch {
      return null;
    }
  })();
  return cached;
}

/** Test seam: forget the cached answer. */
export function resetCountryEqualityCapability(): void {
  cached = null;
}
