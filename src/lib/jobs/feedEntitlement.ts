// One entitlement answer per page, even when the first read is slow.
//
// Why this exists (owner, 12 Dec): the feed resolves entitlement behind a short budget and falls back to Free when the
// read misses it, while /api/jobs/pro waits for the same read with no budget. On a slow read the two routes answered
// differently for the same user in the same second: the feed said Free and returned unscored rows, the pro unlock said
// Pro and returned scored ones, and the page rendered the Pro answer over a Free feed. A reader saw a score the feed's
// own order never used, and the ring disagreed with the sort.
//
// Failing closed is right - a missed read must never show Pro data to a Free reader - but "closed" is not "Free": the
// answer is unknown. So a miss is retried once without the budget, and the caller gets the real answer or null.

export interface FeedEntitlementOptions {
  /** Budget for the first attempt, in milliseconds. */
  budgetMs: number;
}

/**
 * Resolve the feed's entitlement. Returns the first attempt's value when it lands inside the budget; otherwise one
 * unbudgeted retry. Returns null only when both attempts fail, which the caller must treat as "unknown", not "Free".
 */
export async function resolveFeedEntitlement<T>(
  read: () => Promise<T> | PromiseLike<T>,
  options: FeedEntitlementOptions
): Promise<T | null> {
  const budget = Math.max(1, options.budgetMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // `read` is called inside the promise chain, not beside it: a read that throws SYNCHRONOUSLY used to escape this
    // whole function as a rejection instead of the "unknown" it is (measured 16 Dec: a mocked module missing the read
    // left the route serving a Free-shaped page with the reader's company filters dropped, because the throw never
    // reached the null this function promises). A throw is a read that failed, and a failed read is unknown.
    const first = await Promise.race([
      Promise.resolve().then(read).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), budget);
      }),
    ]);
    if (first !== null && first !== undefined) return first;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  // One more try, with no budget: the answer decides what the page is, so it is worth the latency the pool query is
  // already paying. A rejection here is "unknown", which the caller handles.
  try {
    return (await read()) ?? null;
  } catch {
    return null;
  }
}
