import { reportErrorToSentry } from "@/lib/monitoring/sentryErrorReporter";

/**
 * The one deduped client-error reporter.
 *
 * It lives here, rather than inside the React component that installs the
 * window listeners, so a plain module (the jobs feed path) can report a
 * failure without pulling a "use client" component into its import graph.
 * The destination is unchanged: the same consent-gated reporter every error
 * boundary already uses, so a report lands wherever /admin/errors and Sentry
 * read from. There is one reporter, not two.
 */

const DEDUPE_WINDOW_MS = 10_000;
const recentFingerprints = new Map<string, number>();

function fingerprint(error: unknown): string {
  if (error instanceof Error) return `${error.name}:${error.message}`;
  return String(error);
}

function shouldSkipDuplicate(fp: string, now: number): boolean {
  const last = recentFingerprints.get(fp);
  if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return true;
  recentFingerprints.set(fp, now);
  // Bound the map so a long-lived tab cannot grow it without limit.
  if (recentFingerprints.size > 100) {
    recentFingerprints.forEach((ts, key) => {
      if (now - ts >= DEDUPE_WINDOW_MS) recentFingerprints.delete(key);
    });
  }
  return false;
}

/** Exported for tests. */
export function reportClientError(error: unknown, now: number = Date.now()): void {
  if (shouldSkipDuplicate(fingerprint(error), now)) return;
  reportErrorToSentry(error);
}
