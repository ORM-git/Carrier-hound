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
import { emptyEnv } from "@/lib/api/envCheck";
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
  // Every open is logged with its reason, including the one that does not alert (23 Dec 2026). Until now the
  // failed-read case was silent end to end: `reportOnboardingGateOpen` was called once in the middleware, always with
  // "unconfigured", and `shouldAlertOnboardingGateOpen("read-failed")` returns early - so a gate that stood open
  // because a profile read errored left no trace anywhere. A fail-open path nobody counts is a path nobody can weigh.
  //
  // The paging rule is untouched: a database blip must not page anyone, so only "unconfigured" still reaches the
  // error reporter. What changes is that the two outcomes are now distinguishable in the log, which is the surface
  // that can be counted without turning a transient read into a page.
  if (reason === "unconfigured") {
    log.error("onboarding gate has no service-role client; the deploy cannot gate and is failing open", {
      reason,
      consequence: "every account that has not finished onboarding is served the feed",
    });
  } else {
    log.warn("onboarding gate profile read failed; serving the page with the gate unanswered (fail open)", {
      reason,
      consequence: "the reader saw the feed without the gate's answer; this one is a blip, not a deploy fault",
    });
  }
  if (!shouldAlertOnboardingGateOpen(reason)) return;
  try {
    report(
      request,
      new Error(
        `onboarding gate unconfigured: ${emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "onboardingGate")?.error ?? "SUPABASE_SERVICE_ROLE_KEY is not set"}, so the deploy cannot gate and is failing open`
      )
    );
  } catch {
    // Reporting is never a reason to fail the request.
  }
}
