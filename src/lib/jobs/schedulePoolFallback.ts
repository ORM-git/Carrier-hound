// One speculative read, started only after `delayMs`, with a single cancel path. The caller either takes the result
// (the strict pool did not answer in time) or cancels it (strict answered first). The timer is armed and disarmed in
// this one scope so the repo's lifecycle guard can pair them.
export function schedulePoolFallback<T>(delayMs: number, read: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  let pending: Promise<T> | undefined;
  const start = () => {
    if (!pending) {
      pending = Promise.resolve().then(() => read(controller.signal));
      // The strict result can win without awaiting this read, including when the abort rejects it.
      pending.catch(() => undefined);
    }
    return pending;
  };
  let disarm = () => {};
  {
    const handle = setTimeout(start, delayMs);
    let armed = true;
    disarm = () => {
      if (armed) {
        armed = false;
        clearTimeout(handle);
      }
    };
  }
  return {
    take() {
      disarm();
      // If the strict budget was shorter than the hedge delay, start the read now instead of waiting.
      return start();
    },
    cancel() {
      disarm();
      controller.abort();
    },
  };
}
