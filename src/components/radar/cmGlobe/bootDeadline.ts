/**
 * A bound on silence during the globe's boot.
 *
 * Two requests have to finish before anything is drawn, and neither had a deadline: a stalled one left
 * "Loading the globe" up for as long as the browser was willing to wait, with nothing else said. A
 * stall is not a failure - the boot's own error path already handles a rejection - so what was missing
 * was a limit on how long the page may stay quiet.
 *
 * `quietMs` is when the label admits the wait; `abortMs` is when the requests are given up on, which
 * turns a stall into the failure the boot already knows how to report. `stop()` is called once the
 * globe is live so neither fires afterwards.
 */
export interface BootDeadline {
  /** Aborts when the boot passes `abortMs`; hand it to the boot's requests. */
  signal: AbortSignal;
  /** Cancels both timers. Safe to call more than once. */
  stop: () => void;
}

export function startBootDeadline(quietMs: number, abortMs: number, onQuiet: () => void): BootDeadline {
  const controller = new AbortController();
  const quiet = setTimeout(onQuiet, quietMs);
  const abort = setTimeout(() => controller.abort(), abortMs);
  let stopped = false;
  return {
    signal: controller.signal,
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(quiet);
      clearTimeout(abort);
    },
  };
}
