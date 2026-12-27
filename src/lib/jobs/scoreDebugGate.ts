/**
 * Whether a request may carry the per-row scoring breakdown (`?scoreDebug=1`).
 *
 * The field exposes the raw score, the display score, the parts between them, and how many roles, titles and
 * skills the reader's resume profile carried. That is diagnostic output for the scoring lane, not something a
 * reader of the live product should be able to ask for by typing a query param, so it is off unless this
 * deployment turns it on with CM_SCORE_DEBUG=1 - an ordinary server-side variable, never NEXT_PUBLIC_, so it is
 * not compiled into the client bundle.
 *
 * Owner/main, 15 Dec: the field shipped reachable in production and had to be closed the same evening.
 */
export function scoreDebugEnabled(req: { url?: string } | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
  if (env.CM_SCORE_DEBUG !== "1") return false;
  if (!req || typeof req.url !== "string") return false;
  try {
    return new URL(req.url).searchParams.get("scoreDebug") === "1";
  } catch {
    return false;
  }
}
