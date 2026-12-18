/**
 * Sentry is no longer initialised in the client entry.
 *
 * `withSentryConfig` injects this file into the browser entry, so any SDK
 * import here would land in the first load, which is exactly what we are
 * removing. This file now only schedules the lazy load: the SDK is fetched
 * once the page is idle, on the first interaction, or on the first error.
 * Initialisation itself (DSN gate, sample rate, PII scrubbing) lives in
 * src/lib/monitoring/sentryClient.ts.
 */
import { scheduleSentryClientLoad } from "@/lib/monitoring/sentryClient";
import { installEarlyErrorSink } from "@/lib/analytics/earlyErrorSink";
import { installErrorCapture } from "@/lib/analytics/errorCapture";

scheduleSentryClientLoad();
// The funnel needs to know a visitor hit an error before they left, which Sentry alone cannot answer (18 Dec). This is
// additive: Sentry keeps every error it already reported, and the capture is bounded and consent-gated in its own
// module. Installed once, at the same point the Sentry loader is scheduled.
// Order matters: the sink drains the buffer that filled before this bundle existed, then the post-load capture takes
// over and the early script stops listening (so one error is never recorded twice).
installEarlyErrorSink();
installErrorCapture();
