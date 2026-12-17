import * as Sentry from "@sentry/nextjs";
import { scrubSentryEvent, scrubSentrySpan } from "./src/lib/monitoring/sentryScrub";

const SENTRY_DSN = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;

Sentry.init({
  dsn: SENTRY_DSN,
  // Off when DSN is absent
  enabled: !!SENTRY_DSN,
  tracesSampleRate: process.env.NODE_ENV === "production" ? 0.05 : 1.0,

  // The SDK populates user.* from instrumentation unless this is off (its default is on).
  // That is where event.user.ip_address comes from, and where the IP headers stop being
  // stripped from event.request.headers. Off at the source; the scrubber below is the second
  // layer, for every copy the SDK does not attach itself. See lib/monitoring/sentryScrub.ts.
  dataCollection: { userInfo: false },

  // Sanitize any potential PII or tokens before dispatching event
  beforeSend: scrubSentryEvent,
  // Spans carry user.ip_address, user.email, user.name and user.id as attributes, and
  // beforeSend never sees a span. Same scrubber, one container over.
  beforeSendSpan: scrubSentrySpan,
});
