/**
 * The health endpoint's dependency probe (30 Dec 2026).
 *
 * /api/health answered `{"status":"ok"}` with a 200 while /api/jobs/search returned 503 and /api/radar returned 500 in
 * the same minute during the 29 Dec database pause. A check that cannot fail is not a check: a monitor reading that
 * endpoint learned nothing, which is the same defect as the source-health gate reading green over a dead source.
 *
 * Two rules keep the probe from becoming its own outage:
 * - one cheap read (a limit-1 select), never a count or anything that can scan;
 * - a short timeout, and a timeout is the degraded answer, not a retry.
 *
 * The HTTP code stays 200 in both states, so a plain uptime monitor keeps working; the `status` field is what flips.
 */

export const DB_PROBE_TIMEOUT_MS = 1500;

export type HealthBody = { status: "ok" | "degraded"; db: "ok" | "unavailable" };

/** The body a monitor reads. `status` is the field that flips; the HTTP code does not. */
export function healthBody(dbOk: boolean): HealthBody {
  return dbOk ? { status: "ok", db: "ok" } : { status: "degraded", db: "unavailable" };
}

/**
 * Runs one read and answers whether it came back clean inside the budget. A rejection, an error result and a timeout
 * are all "no": an unknown dependency state is not a healthy one.
 */
export async function probeWithTimeout(
  run: () => PromiseLike<{ error?: unknown }> | Promise<{ error?: unknown }>,
  timeoutMs: number = DB_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = Promise.resolve(run()).then(
      (result) => !result?.error,
      () => false,
    );
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    return await Promise.race([read, timeout]);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
