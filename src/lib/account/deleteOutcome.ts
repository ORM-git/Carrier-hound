/**
 * What an account-deletion attempt actually settled on.
 *
 * Account deletion is the one irreversible action in the product, so the branch that decides what happened is the one
 * place that must never be read-only-verified. It used to live inside the settings page's click handler, where the
 * page harness could not reach it (that harness runs out of memory on this box), so it is a unit here and the page
 * only acts on the answer.
 *
 * Three outcomes, and they are deliberately separate:
 *   deleted      - the server confirmed it. The account is gone.
 *   unconfirmed  - the request never answered inside its bound. The account may or may not be gone, and the reader has
 *                  to be told that rather than shown a page that may not exist any more.
 *   failed       - the server answered and refused, or the call failed outright. The account is still there.
 */

export type DeleteAccountOutcome =
  | { kind: "deleted" }
  | { kind: "unconfirmed"; message: string }
  | { kind: "failed"; message: string };

export const DELETION_UNCONFIRMED_MESSAGE =
  "We couldn't confirm the deletion. If your account is gone, signing in again will say so.";

export const DELETION_FAILED_MESSAGE = "An unexpected error occurred while deleting your account.";

/** The prefix `awaitWithBound` puts on its rejection, so a timeout is never mistaken for a refusal. */
const TIMEOUT_PREFIX = "Account deletion did not answer";

/** A request that came back: the server's own answer decides between deleted and failed. */
export function interpretDeletionAnswer(res: Response, body: unknown): DeleteAccountOutcome {
  const success = Boolean(body && typeof body === "object" && (body as { success?: unknown }).success === true);
  if (res.ok && success) return { kind: "deleted" };
  const message =
    body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
      ? (body as { error: string }).error
      : DELETION_FAILED_MESSAGE;
  return { kind: "failed", message };
}

/** A request that did not come back: a timeout is unconfirmed, anything else is a failure. */
export function interpretDeletionError(err: unknown): DeleteAccountOutcome {
  const message = String((err as { message?: unknown })?.message ?? "");
  if (message.startsWith(TIMEOUT_PREFIX)) return { kind: "unconfirmed", message: DELETION_UNCONFIRMED_MESSAGE };
  return { kind: "failed", message: message || DELETION_FAILED_MESSAGE };
}
