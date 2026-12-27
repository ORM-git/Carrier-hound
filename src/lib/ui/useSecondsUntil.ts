"use client";

import { useEffect, useState } from "react";

/**
 * Whole seconds left until `at`, ticking once a second and stopping at 0.
 *
 * A `Retry-After` is the route telling the caller when it will answer again. A surface that says the number and
 * holds its Retry until it passes is honouring it; one that offers the same button immediately invites a tap that
 * can only be refused, which reads as the site being broken a second time.
 *
 * `at` is an absolute instant (`Date.now() + wait`), not a duration, so a re-render or a prop identity change does
 * not restart the clock the reader is watching.
 */
export function useSecondsUntil(at: number | null | undefined): number {
  const secondsUntil = () =>
    typeof at === "number" && Number.isFinite(at) ? Math.max(0, Math.ceil((at - Date.now()) / 1000)) : 0;
  const [seconds, setSeconds] = useState(secondsUntil);

  useEffect(() => {
    if (typeof at !== "number" || !Number.isFinite(at)) {
      setSeconds(0);
      return;
    }
    setSeconds(Math.max(0, Math.ceil((at - Date.now()) / 1000)));
    const id = setInterval(() => {
      const left = Math.max(0, Math.ceil((at - Date.now()) / 1000));
      setSeconds(left);
      if (left <= 0) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [at]);

  return seconds;
}
