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

scheduleSentryClientLoad();
