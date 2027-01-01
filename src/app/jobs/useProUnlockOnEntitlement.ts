import { useEffect, useRef } from "react";
import { unlockProJobDetails, type LiveJob } from "@/lib/jobs/service";
import { isMaskedCompany } from "@/lib/jobs/radarCompanies";

/**
 * Row 38: a cold signed-in load leaves before billing answers, and the feed's queryKey deliberately excludes isPro,
 * so the feed never re-runs and the Pro unlock never fires. Every card stays masked, and the ones with no logo are
 * hidden. This unlocks the rows already on screen once, in place, without refetching the feed (which is the race
 * queryKey exists to avoid).
 *
 * It takes the rows themselves, not a ref, so the effect has a signal it can depend on. QA found the ordering that
 * a ref misses: on a slow feed the entitlement wins the race, the hook runs with isPro already true and the list
 * still empty, and nothing ever re-ran it when the rows landed, so the cards stayed masked for the visit. With the
 * rows in the dependency list the effect runs again when they arrive, and doneRef keeps it to one POST.
 *
 * The gate is the point, so it lives here where it can be tested on its own:
 * - a Free reader never reaches the call, because isPro never becomes true;
 * - a re-render, a re-mount or a second isPro transition cannot issue a second POST;
 * - a failed POST is reported once and then left alone, and the rows stay masked rather than retrying in a loop;
 * - rows the server already unlocked issue no request at all.
 * Even if something did reach the call, the route decides: a non-Pro session gets the same masked rows back.
 */
export function useProUnlockOnEntitlement(opts: {
  isPro: boolean;
  userId?: string | null;
  rows: LiveJob[];
  onUnlocked: (rows: LiveJob[]) => void;
  onFailure?: () => void;
}) {
  const { isPro, userId, rows, onUnlocked, onFailure } = opts;
  const doneRef = useRef(false);
  const failedRef = useRef(false);
  // Callbacks are read through a ref so a caller passing an inline function cannot re-run the effect.
  const callbacks = useRef({ onUnlocked, onFailure });
  callbacks.current = { onUnlocked, onFailure };

  useEffect(() => {
    if (!isPro || !userId) return;
    if (doneRef.current || failedRef.current) return;
    if (!rows.length) return;
    const masked = rows.some((j) => isMaskedCompany(j.company) || (!j.logoUrl && !j.logo_url));
    if (!masked) {
      doneRef.current = true;
      return;
    }
    doneRef.current = true;
    const signature = (list: LiveJob[]) => list.map((j) => `${j.company}|${j.logoUrl ?? j.logo_url ?? ""}`).join(",");
    const before = signature(rows);
    void unlockProJobDetails(rows).then((res) => {
      if (!res.ok) {
        // The rows keep their proUnlockError. It is the lock signal, not just a banner flag: the Similar rail reads it
        // to decide whether the logo hide policy applies, so deleting it made a failed unlock subtract rows from what
        // the reader sees (QA, #1722 head 7d312c01: fx-2 vanished from the rail). The dead-end Retry is prevented
        // where the button lives instead - the page hides it once this failure is reported - and failedRef already
        // refuses a second POST.
        failedRef.current = true;
        callbacks.current.onFailure?.();
        return;
      }
      // Only tell the page something changed when something did. A POST that unlocked nothing must not re-render
      // the list as though it had.
      if (signature(rows) !== before) callbacks.current.onUnlocked([...rows]);
    });
  }, [isPro, userId, rows]);
}
