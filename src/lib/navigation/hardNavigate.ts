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

/**
 * How long a terminal exit waits for the read it depends on before it stops waiting.
 *
 * Every terminal exit - sign-in, the Terms gate, sign-out, account deletion, onboarding finish - is a place where the
 * reader has nothing else to do and no way back. Each of them waits for one network answer first, and a wait with no
 * bound is the same dead screen as a navigation that never commits.
 */
export const TERMINAL_BOUND_MS = 8000;

/**
 * Resolves with `work`, or rejects once `ms` has passed. The timer is cleared in the same scope it is set in, which is
 * the shape scripts/test-lifecycle-cleanup.ts pairs.
 */
export async function awaitWithBound<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
