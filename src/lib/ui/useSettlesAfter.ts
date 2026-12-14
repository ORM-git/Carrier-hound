"use client";

import { useEffect, useState } from "react";

/**
 * A loading flag that stops being allowed to say "checking" after `ms`.
 *
 * A control that is still waiting on a read can honestly say it is checking - for a moment. Past that moment the
 * same sentence becomes the unbounded loading state the owner keeps catching: the control never settles, and the
 * reader is told a check is in progress that may never answer. This turns such a flag into two facts: still
 * checking, or took too long. The caller keeps its own "unavailable" sentence for the second one.
 */
export function useSettlesAfter(active: boolean, ms: number): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!active) {
      setSettled(false);
      return;
    }
    const t = setTimeout(() => setSettled(true), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return settled;
}
