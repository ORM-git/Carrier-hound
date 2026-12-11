/**
 * A 403 from a jobs route has two meanings in this app, and each belongs on a surface
 * that already exists:
 *
 *   - "Pro subscription required ..." is the entitlement gate. The jobs page already
 *     owns a paywall modal, so that is where it goes.
 *   - "Account suspended ..." is the ban check. The app already has a global blocked
 *     account notice, driven by a stored flag and the auth-updated event.
 *
 * Routing both to one surface would tell a suspended account to buy a subscription,
 * the same defect class as a temporary-issue card on a permanent answer. The response
 * body is the only thing that tells them apart, so it is read before routing.
 */

export type ForbiddenSurface = "paywall" | "suspended";

const SUSPENDED = /suspend|revoke|blocked|banned/i;

export function forbiddenSurfaceFromBody(body: unknown): ForbiddenSurface {
  const message =
    typeof body === "object" && body !== null
      ? String((body as { error?: unknown }).error ?? (body as { message?: unknown }).message ?? "")
      : "";
  return SUSPENDED.test(message) ? "suspended" : "paywall";
}

/** An unreadable 403 body cannot tell us which gate answered, so it takes the paywall, the recoverable one. */
export async function readForbiddenSurface(res: { json: () => Promise<unknown> }): Promise<ForbiddenSurface> {
  try {
    return forbiddenSurfaceFromBody(await res.json());
  } catch {
    return "paywall";
  }
}
