/**
 * What the bottom of the feed shows. The tail (sentinel, "Loading Positions...", the Retry button) belongs to a list
 * that can continue, so it is gated on canLoadMore - except for a failed continuation, where the failure line and its
 * Retry are the only way forward. Gating that on hasNextPage strands a reader with rows on screen and no way to ask
 * for more, which is the case this rule exists to prevent. The end-of-list line is the exact inverse: it must never
 * appear next to a Retry.
 */
export function continuationTailVisible(args: { canLoadMore: boolean; loadMoreError: boolean }): boolean {
  return args.canLoadMore || args.loadMoreError;
}

export function endOfListVisible(args: { canLoadMore: boolean; loadMoreError: boolean }): boolean {
  return !args.canLoadMore && !args.loadMoreError;
}
