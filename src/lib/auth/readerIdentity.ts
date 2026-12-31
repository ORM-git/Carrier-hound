/**
 * Who the token on a request belongs to, with "we could not find out" kept apart from "nobody" (30 Dec 2026).
 *
 * `auth.getUser(token)` answers no user both when the auth service REFUSES a token and when it did not answer at all.
 * The job routes read only the user, so a signed-in reader whose check failed was served the guest page: masked rows,
 * no scores and `isPro: false`, which the jobs page draws as a Free plan.
 */
export interface ReaderIdentity {
  /** Null and not `unread`: the auth service refused the token. A guest is the honest answer. */
  user: { id: string } | null;
  /** No verdict (network failure, 429, 5xx, a throw). Not a guest: a reader we could not place. */
  unread: boolean;
}

/** True for an error that says the question was not answered, as opposed to an answer of "no". */
function noVerdict(error: any): boolean {
  if (!error) return false;
  return error.name === "AuthRetryableFetchError" || error.status === 0 || error.status === 429 || error.status >= 500;
}

export async function readReaderIdentity(
  admin: { auth: { getUser: (token: string) => PromiseLike<any> } },
  token: string
): Promise<ReaderIdentity> {
  try {
    const { data, error } = await admin.auth.getUser(token);
    return data?.user ? { user: data.user, unread: false } : { user: null, unread: noVerdict(error) };
  } catch {
    return { user: null, unread: true };
  }
}
