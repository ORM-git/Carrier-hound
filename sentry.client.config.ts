import { scheduleSentryInit } from "./src/lib/monitoring/sentryClient";

/**
 * The SDK is no longer imported or initialised here at module scope: that put the whole browser SDK
 * in the chunk every page loads before it can fetch anything, which is what `scheduleSentryInit`
 * fixes. This file stays because the Sentry build plugin injects it into the client bundle, and it
 * now only schedules the load for after the page is interactive.
 *
 * The options themselves live in `buildSentryOptions()` so there is one copy of them.
 */
scheduleSentryInit();
