/**
 * Where a confirmed payment sends the reader next.
 *
 * The apply flow reaches the payment screen as /pricing?next=<job path>, so paying takes the reader back to the
 * job they were applying to instead of the top of the pricing page. That value arrives in a query string, and
 * checkout ends with `window.location.href = target`, so anything that is not a path on this site is refused
 * here: a bare "/pricing" is the safe default, never an address the query string chose.
 */
export function safeInternalPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const path = raw.trim();
  if (!path || path.length > 512) return null;
  // Same-site only. "//host" and "/\\host" are read as protocol-relative by browsers, and a backslash
  // anywhere is normalised to a slash by some of them, so both are refused outright.
  if (!path.startsWith("/")) return null;
  if (path.startsWith("//") || path.includes("\\")) return null;
  // Whitespace and control characters can smuggle a different target past a reader looking at the link.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s]/.test(path)) return null;
  return path;
}

/**
 * The feed a reader came from, for a control that says "Back to jobs".
 *
 * Owner, 20 Dec 2026, after tapping a card, landing on pricing and tapping back: "back to jobs me tap hoga to /jobs me
 * jahan tap kiya tha wahan ana chyiye". The control honoured ?next, and ?next is the job's own path (`/jobs?id=<job>`)
 * because that is what a confirmed payment returns to - so "back" reopened the job detail instead of the list, which is
 * the opposite of going back. The id is the only thing that makes the page a detail: drop it, keep every other filter
 * the reader had, and the feed's own snapshot restores the rows and the scroll offset they left (jobsBackRestore).
 */
export function listReturnPath(raw: unknown): string {
  // The feed restores the rows and the offset the reader left at, and needs to be told this arrival is a return: a Link
  // is a push, which replaces the history entry its snapshot is tagged on, so the marker rides in the link rather than
  // in a storage helper the pricing route would have to import (see feedBackRestore). Every way back is a return,
  // including the one that carries no next at all.
  const path = safeInternalPath(raw);
  const [base, query = ""] = (path || "").split("?");
  if (!path || base !== "/jobs") return "/jobs?resume=1";
  const params = new URLSearchParams(query);
  params.delete("id");
  params.delete("jobId");
  const rest = params.toString();
  return `/jobs?${rest ? `${rest}&` : ""}resume=1`;
}

/**
 * True for the profile page, the one page besides a job that a payment hands its buyer back to (owner, 31 Dec 2026):
 * a Free reader who taps an upload or a save there is sent to the plans, and wants that page again once they have paid.
 */
export function isProfileReturnPath(path: string | null): boolean {
  return path !== null && path.split(/[?#]/)[0] === "/profile";
}
