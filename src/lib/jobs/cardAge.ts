// One age renderer for the job card at every viewport, and a clamped one for posted_at elsewhere.
//
// Owner decision 9 Dec: the card shows the CM arrival age (first_seen_at) only, never the employer
// posting time, at every viewport. first_seen_at cannot be wrong; posted_at demonstrably can (one
// row carries 2026-12-30), so the honest fact is the one we control. Before this, the desktop pill
// formatted posted_at while the mobile footer formatted first_seen_at, so the same job read
// "Just now" on one and "4 days ago" on the other.
//
// posted_at is still read elsewhere (job detail), so postedAgeLabel keeps the future clamp and the
// one-time log as a safety net: a bad ingest date shows up in the logs instead of becoming a fake
// "Just now". The clamp is not the fix for the split; the single arrival renderer is.

/** Clock skew we accept without calling a date "future". */
const CLOCK_SKEW_MS = 5 * 60_000;
/** Values already logged, so one bad row cannot flood the console on every render. */
const loggedFuture = new Set<string>();

function relativeAge(at: number, now: number): string {
  const hours = Math.floor(Math.max(now - at, 0) / 3_600_000);
  if (hours < 1) return "Just now";
  if (hours === 1) return "1 hour ago";
  if (hours < 24) return `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "1 day ago";
  if (days < 30) return `${days} days ago`;
  return `${Math.floor(days / 30)} mo ago`;
}

/**
 * The card's age label: when CareerMonke first saw the job. Nothing when the arrival is unknown,
 * unparseable or in the future (a future arrival is a bad clock, never "Just now").
 */
export function arrivalAgeLabel(firstSeenAt: string | null | undefined, now: number = Date.now()): string {
  if (!firstSeenAt) return "";
  const raw = String(firstSeenAt).trim();
  if (!raw) return "";
  const at = new Date(raw).getTime();
  if (!Number.isFinite(at)) return "";
  if (at > now + CLOCK_SKEW_MS) return "";
  return relativeAge(at, now);
}

/**
 * The employer's posted age, for surfaces that show posted_at. A date in the future is clamped to
 * "Just now" and logged once per value.
 */
export function postedAgeLabel(postedAt: string | null | undefined, now: number = Date.now()): string {
  if (!postedAt) return "";
  const raw = String(postedAt).trim();
  if (!raw) return "";
  if (raw.toLowerCase() === "today") return "Today";
  const at = new Date(raw).getTime();
  if (!Number.isFinite(at)) return "";
  if (at > now + CLOCK_SKEW_MS) {
    if (!loggedFuture.has(raw)) {
      loggedFuture.add(raw);
      if (loggedFuture.size > 200) loggedFuture.clear();
      console.warn(`[jobs] posted_at is in the future, showing "Just now": ${raw}`);
    }
    return "Just now";
  }
  return relativeAge(at, now);
}
