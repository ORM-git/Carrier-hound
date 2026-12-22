/**
 * src/lib/auth/onboardingGateConfig.ts
 *
 * The /jobs onboarding gate has two ways to stand open, and they are not the same event.
 *
 *   "read-failed"  - the profile read answered with an error: a database blip, transient and reader-side. The gate
 *                    serves the page, which is the owner's fail-open rule (10 Dec), and stays quiet.
 *   "unconfigured" - the deploy has no service-role client, so the read never ran at all. Nothing about the reader
 *                    is wrong here: the deploy is serving every unfinished account a feed, and would keep doing it
 *                    for as long as it lives, because from the outside this looks exactly like the blip above.
 *
 * Owner, 21 Dec 2026, via main: "a deploy that cannot gate should be loud, not quiet". So the credential case reports
 * an error event and the failed-read case does not. Both still fail open: failing closed would lock a paying reader
 * out on a database blip, which is the worse fault of the two.
 */
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "auth/onboardingGateConfig" } });

export type OnboardingGateOpenReason = "read-failed" | "unconfigured";

/**
 * Only a deploy that cannot gate alerts. A failed read is a reader-side blip that the fail-open rule already
 * covers, and alerting on it would turn every database hiccup into a page.
 */
export function shouldAlertOnboardingGateOpen(reason: OnboardingGateOpenReason): boolean {
  return reason === "unconfigured";
}

/**
 * Records why the gate stood open. Never throws and never changes the response: the page is served either way.
 * `report` is injectable so the cell can assert which case reports without standing up Sentry.
 */
export function reportOnboardingGateOpen(
  request: Request,
  reason: OnboardingGateOpenReason,
  report: (request: Request, error: unknown) => void = reportRequestErrorToSentry
): void {
  if (!shouldAlertOnboardingGateOpen(reason)) return;
  log.error("onboarding gate has no service-role client; the deploy cannot gate and is failing open", {
    consequence: "every account that has not finished onboarding is served the feed",
  });
  try {
    report(
      request,
      new Error(
        "onboarding gate unconfigured: SUPABASE_SERVICE_ROLE_KEY is not set, so the deploy cannot gate and is failing open"
      )
    );
  } catch {
    // Reporting is never a reason to fail the request.
  }
}
