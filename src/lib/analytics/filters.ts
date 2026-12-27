/**
 * filter_changed, emitted by the filter control that was used rather than by one page.
 *
 * Every surface that has a filter control routes its user action through here: the /jobs feed bar, the job
 * detail panel on the same route, the filter sheets, the phone video sheet, and both radar globes. The path
 * is read when the event is emitted, so a control mounted anywhere reports the surface it was used on.
 *
 * Consent, the PostHog key and init timing are phCapture's business; this only shapes the event. A filter
 * change must never break on analytics, so everything here fails open.
 */
import { phCapture } from "@/lib/analytics/posthog";

export function trackFilterChanged(pathname?: string, control?: string): void {
  try {
    const path = pathname || (typeof window !== "undefined" ? window.location.pathname : "");
    if (!path) return;
    // `control` names which control was used when one surface has more than one (the radar's role chips and its
    // sort tabs). Absent everywhere else, so the event is unchanged for the surfaces that only have one.
    phCapture("filter_changed", control ? { path, control } : { path });
  } catch {
    // fail-open: analytics never blocks a filter change
  }
}
