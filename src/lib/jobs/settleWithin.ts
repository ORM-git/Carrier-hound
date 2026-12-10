/**
 * Resolves with the promise's value, or with `fallback` after `ms`.
 *
 * A read that hangs (neither resolves nor rejects) holds every caller behind it forever, and a
 * rejection handler never runs for it. The Jobs page's initial context load feeds the account state the
 * feed renders with, so an unbounded read there leaves the preferences unapplied and the Saved and
 * Applied counts at zero: a quiet wrong answer instead of a visible one.
 */
export async function settleWithin<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
