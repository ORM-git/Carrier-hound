import { createClient } from "../supabase/client";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "auth/sessionIdentity" } });

export interface SessionIdentity {
  userId: string | null;
  email: string | null;
}

/**
 * One identity resolution per boot, shared by every loader that needs it.
 *
 * Three loaders on the jobs page used to resolve the signed-in user themselves: the subscription read and
 * the candidate profile each did getSession() and, when the session was not in memory yet, their own
 * getUser() call. Concurrent callers now share a single in-flight lookup, so a cold load costs one
 * resolution instead of one per loader.
 *
 * The promise is dropped the moment it settles: a later call (sign-out, sign-in, another tab, a retry)
 * always resolves fresh and can never hand back a stale identity. An explicit client is never shared.
 */
let inFlight: Promise<SessionIdentity> | null = null;

export function resolveSessionIdentity(clientOverride?: any): Promise<SessionIdentity> {
  if (clientOverride) return resolveWith(clientOverride);
  if (!inFlight) {
    const client = createClient();
    inFlight = resolveWith(client).finally(() => { inFlight = null; });
  }
  return inFlight;
}

async function resolveWith(client: any): Promise<SessionIdentity> {
  try {
    const { data: { session } } = await client.auth.getSession();
    if (session?.user) {
      return { userId: session.user.id ?? null, email: session.user.email ?? null };
    }
    const { data: { user } } = await client.auth.getUser();
    return { userId: user?.id ?? null, email: user?.email ?? null };
  } catch (err) {
    log.warn("session identity resolution failed", { error: err });
    return { userId: null, email: null };
  }
}
