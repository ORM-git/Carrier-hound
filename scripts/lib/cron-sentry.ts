/**
 * Cron failure visibility (Backend sheet rank 34).
 *
 * Scheduled scripts (GitHub Actions cron workflows) previously surfaced
 * failures only as GitHub failure emails. This helper reports fatal cron
 * errors to Sentry (via the existing server config: DSN-gated, PII-scrubbed,
 * off when no DSN) tagged with the cron name, then flushes so short-lived
 * script processes actually deliver the event before exiting.
 *
 * Fail-open by design: reporting must never change a cron's exit behavior.
 *
 * It returns whether a Sentry client was actually configured, and that return value is the only honest answer to "was
 * this delivered" (28 Dec 2026). `captureMessage` with no DSN is a no-op and `flush` still resolves, so a caller that
 * treated "did not throw" as "delivered" reported every alert as sent while it went nowhere - which is how the alert
 * path stayed silent with nobody able to see it.
 */

import "../../sentry.server.config";
import * as Sentry from "@sentry/nextjs";

/**
 * Whether anything this module sends will actually reach Sentry.
 *
 * `Sentry.getClient() != null` is NOT the test, and writing it that way is how the first version of this helper passed
 * its own cell while sending nothing: `Sentry.init({ dsn: undefined, enabled: false })` still builds a client object, so
 * the client exists and is switched off. The client's options are the only place that says which of the two it is - no
 * DSN, or `enabled: false`, means nothing is delivered.
 *
 * The third time in one day that a check answered a different question than the one asked: the source-health exit code
 * that measured "a dead board was found" and reported it as "the sweep failed", a guard that greps for `process.exit(1)`
 * while the exit came from a ternary, and this probe. Each one passed, each one was about the wrong thing, and none of
 * them could fail on the case it existed for.
 */
export function sentryIsConfigured(): boolean {
  try {
    const options = Sentry.getClient()?.getOptions();
    if (!options) return false;
    if (options.enabled === false) return false;
    return Boolean(options.dsn);
  } catch {
    return false;
  }
}

export async function reportCronFailure(cronName: string, err: unknown): Promise<boolean> {
  try {
    Sentry.withScope((scope) => {
      scope.setTag("cron", cronName);
      Sentry.captureException(err);
    });
    await Sentry.flush(2000);
    return sentryIsConfigured();
  } catch {
    // Never let monitoring break the cron's own exit path.
    return false;
  }
}

export async function reportCronFailureMessage(
  cronName: string,
  message: string,
  extra?: Record<string, unknown>
): Promise<boolean> {
  try {
    Sentry.withScope((scope) => {
      scope.setTag("cron", cronName);
      if (extra) {
        scope.setExtras(extra);
      }
      Sentry.captureMessage(message, "error");
    });
    await Sentry.flush(2000);
    return sentryIsConfigured();
  } catch {
    // Never let monitoring break the cron's own exit path.
    return false;
  }
}
