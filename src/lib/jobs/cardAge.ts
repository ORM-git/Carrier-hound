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
export function arrivalAgeLabel(
  firstSeenAt: string | null | undefined,
  now: number = Date.now()
): string {
  if (!firstSeenAt) return "";
  const raw = String(firstSeenAt).trim();
  if (!raw) return "";
  const at = new Date(raw).getTime();
  if (!Number.isFinite(at)) return "";
  if (at > now + CLOCK_SKEW_MS) return "";
  // Owner request, 21 Dec 2026: keep the card's arrival-time tag through day five, then omit
  // the text without changing whether or where the job itself appears.
  const ageDays = Math.floor(Math.max(now - at, 0) / 86_400_000);
  if (ageDays > 5) return "";
  // Labelled as arrival, not as the employer's posting date (main, 23 Dec 2026). The detail page shows posted_at, so
  // the same job read "3 days ago" on the card and "2 mo ago" on the page it opened, which reads as the product
  // contradicting itself: a posting the employer published two months ago that CareerMonke first saw three days ago
  // is two true facts, and only the label tells them apart.
  const age = relativeAge(at, now);
  return age === "Just now" ? "Added today" : `Added ${age}`;
}

/** Feed literals that are not timestamps. Main printed "Posted recently" for these; the owner kept it. */
const RELATIVE_LITERALS = new Set(["today", "recently", "recently posted"]);

/**
 * The employer's posted age, for the surfaces that show posted_at (the job detail).
 *
 * Owner decision 9 Dec: this only ever produces a relative age from a real parseable timestamp. A
 * feed literal ("today", "recently", "recently posted") is not a timestamp, so it keeps main's
 * wording, "Posted recently", and never a bare "Today". A missing or unparseable date renders
 * nothing at all, which is what hides the detail header's separator instead of leaving it dangling.
 * A date in the future is clamped to "Just now" and logged once per value.
 *
 * Owner, 20 Dec 2026 (via main): a posting older than thirty days shows its REAL age. This used to
 * keep main's "Posted recently", which is a false statement about a two-month-old posting and the
 * one thing a reader uses the age for is deciding whether it is still worth applying to. A feed
 * literal still reads "Posted recently" - a literal is not a date, and inventing an age for it
 * would be worse than the vague wording.
 */
export function postedAgeLabel(
  postedAt: string | null | undefined,
  now: number = Date.now()
): string {
  if (!postedAt) return "";
  const raw = String(postedAt).trim();
  if (!raw) return "";
  if (RELATIVE_LITERALS.has(raw.toLowerCase())) return "Posted recently";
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
  // Owner, 20 Dec 2026 (via main): a posting older than thirty days shows its REAL age. This branch used to
  // return "Posted recently", which is a false statement about a two-month-old posting, and the age is what a
  // reader uses to decide whether the posting is still worth their time. Everything newer keeps the bare
  // relative wording it always had.
  const hours = Math.floor(Math.max(now - at, 0) / 3_600_000);
  if (hours >= 24 * 30) return `Posted ${relativeAge(at, now)}`;
  return relativeAge(at, now);
}
