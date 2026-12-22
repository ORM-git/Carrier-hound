/**
 * Who the feed answered, as a response header.
 *
 * Owner report, 21 Dec 2026: a guest answer and an unscored signed-in answer render identically - 25 masked rows
 * with no number, no notice, and nothing on screen that says which one the reader got. The ambiguity cost three
 * wrong conclusions in one day (a guest answer read as a broken endpoint, a guest answer read as a scoring
 * collapse, and a session failure read as an unranked list). The route knows the answer; this publishes it.
 *
 * Observability only: no behaviour change, no body field, nothing on screen. `unknown` is for an answer built
 * before the identity or the plan read settled (a rate limit, a validation error, an unreadable plan), which is
 * honest rather than a guess - and `unknown` with a bearer present is itself the signal that a session was sent
 * and could not be resolved.
 */
export type ViewerTier = "guest" | "free" | "pro" | "unknown";

export const VIEWER_HEADER = "x-cm-viewer";

export function viewerTierOf(args: { signedIn: boolean; isPro: boolean | null | undefined }): ViewerTier {
  if (!args.signedIn) return "guest";
  if (args.isPro === true) return "pro";
  if (args.isPro === false) return "free";
  return "unknown";
}
