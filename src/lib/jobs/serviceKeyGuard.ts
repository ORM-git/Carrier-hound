/**
 * One loud, quiet signal for the deployment state where no Supabase service key is configured.
 *
 * With no service key every route falls back to the `jobs_public` view, which masks every paid-only column for
 * everyone - Pro included - because the view decides masking from the caller's role, and without the key the
 * caller is never service_role. The site then looks fine and serves masked data to paying users, and a guest's
 * city filter matches nothing at all because the view masks `location` to an empty string before any predicate
 * runs.
 *
 * That is a configuration fault, not an outage: a 500 would take a working (if degraded) read away from users,
 * which is worse. So the read stays, and the state is made loud where a monitor can see it:
 *   - GET /api/health reports `status: "degraded"` with `reason: "no_service_key"`.
 *   - Each route logs it once per process, not once per request.
 */
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";

export const DEGRADED_NO_SERVICE_KEY = "no_service_key";

export function serviceKeyPresent(cfEnv?: Record<string, any>): boolean {
  return Boolean(
    getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) || getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv)
  );
}

let warned = false;

/** True the first time it is called in this process, false afterwards. Tests can reset it. */
export function warnMissingServiceKeyOnce(log: { warn: (...args: any[]) => void }): boolean {
  if (warned) return false;
  warned = true;
  log.warn(
    "supabase service key absent: every paid-only column is masked for every reader, including Pro, and guest location filters cannot match. This is a configuration fault, not a request error.",
    { reason: DEGRADED_NO_SERVICE_KEY }
  );
  return true;
}

/** Test-only: forget that the warning was already emitted. */
export function resetServiceKeyWarningForTests(): void {
  warned = false;
}
