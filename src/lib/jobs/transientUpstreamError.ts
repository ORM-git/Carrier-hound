/**
 * A failure that is worth exactly one more attempt, and nothing else.
 *
 * The search route already owns every failure that has a better answer than a retry: a statement timeout has
 * its own ladder (57014, then plain posted_at order, then narrower posted_at windows), an unsupported FTS
 * column has its substring fallback, and a page past the end of the result set (416 / PGRST103) is an empty
 * page. What is left is the upstream blip - a gateway 5xx, a dropped socket, a connection PostgREST could not
 * make - which today ends the request as a 503 the first time it happens.
 *
 * Deliberately narrow. A client or query error (PGRST1xx, 4xx, a Postgres data or statement error) is a bug or
 * a bad parameter and must never be retried, and an unrecognised shape is not retried either: a bounded retry
 * is only worth spending where the failure itself says it is transient.
 */
export function isTransientUpstreamError(
  error: { code?: unknown; message?: unknown } | null | undefined
): boolean {
  if (!error) return false;
  const code = String(error.code ?? "").trim();
  const message = String(error.message ?? "").toLowerCase();

  // Owned by the timeout ladder above; retrying it here would spend the request's budget twice.
  if (code === "57014" || message.includes("57014") || message.includes("statement timeout")) return false;
  // PostgREST client errors: a malformed or unsupported query, not a blip.
  if (/^PGRST1\d\d$/.test(code)) return false;

  if (code === "PGRST000") return true; // the connection to the database failed
  if (/^5\d\d$/.test(code)) return true; // a gateway/HTTP 5xx surfaced as a code
  if (/^(08|53|57|58)/.test(code)) return true; // Postgres connection, resource, operator and system classes

  return /fetch failed|econnreset|econnrefused|etimedout|eai_again|socket hang up|network error|bad gateway|service unavailable|gateway timeout/.test(
    message
  );
}
