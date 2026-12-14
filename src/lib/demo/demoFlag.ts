/**
 * The one flag the guest demo is gated on, read the same way from both sides of the funnel.
 *
 * Owner, 14 Dec: the landing's CTA is a static export, so it reads the flag at build time, while the demo routes read
 * it per request. Two names would let those two drift into the state that is worse than either: a CTA that offers a
 * demo the API answers 404 for. So there is one name, `NEXT_PUBLIC_GUEST_DEMO_ENABLED`, one rule (strict_one, the
 * exact string "1"), and the host sets it for the build and for the runtime in the same change.
 *
 * The registry entry lives in src/lib/flags/flags.ts with scope "public-build", so the flag is documented in the one
 * place every env-driven flag is listed.
 */

import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { isFlagEnabled } from "@/lib/flags/flags";

export const DEMO_FUNNEL_FLAG = "NEXT_PUBLIC_GUEST_DEMO_ENABLED";

/** True only for the exact string "1". Unset, "true", "yes" and every other spelling are off. */
export function demoFunnelEnabled(cfEnv?: Record<string, any>): boolean {
  const raw = getRuntimeEnv(DEMO_FUNNEL_FLAG, cfEnv);
  return isFlagEnabled(DEMO_FUNNEL_FLAG, { [DEMO_FUNNEL_FLAG]: raw });
}

/**
 * The key the session token is signed with. It is an existing server secret, never sent to the browser, and the
 * token module derives its own HMAC key from it with a domain label, so this key is not reused as-is anywhere.
 */
export function demoSigningSecret(cfEnv?: Record<string, any>): string | null {
  return (
    getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) ||
    getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv) ||
    null
  );
}
