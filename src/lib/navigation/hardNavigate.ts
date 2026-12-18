/**
 * Navigate by replacing the document, not by a client-side route change.
 *
 * A soft navigation (router.replace/push) only commits once the destination's RSC payload arrives. On a stalled
 * network it does not fail and does not time out - it leaves the reader on the page they were on, with no timer and no
 * control to try again. Measured 18 Dec 2026 on /start: three deadline firings in one session produced no $pageleave,
 * no $pageview and no new document for seven minutes while the reader sat on a spinner.
 *
 * A hard navigation replaces the document immediately: the browser shows its own progress, a failed load is a failed
 * load the reader can retry, and the destination page arrives as a pageview rather than as an invisible pending state.
 * Use this wherever the reader must leave a screen that is already misbehaving.
 */
export function hardNavigate(url: string): void {
  if (typeof window === "undefined") return;
  window.location.replace(url);
}
