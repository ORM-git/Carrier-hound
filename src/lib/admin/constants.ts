/**
 * Client-safe admin predicates.
 *
 * The admin allow-list itself (the addresses) lives in allowList.server.ts and must not be imported here or
 * re-exported from here: a re-export would pull the address straight back into any client bundle that imports
 * this module. Anything that needs the list belongs on the server.
 */

/**
 * Checks whether a Supabase Auth user has a verified email address via server-owned
 * `email_confirmed_at` or `confirmed_at` timestamps only (never user_metadata).
 */
export function isUserEmailVerified(user: any): boolean {
  if (!user || typeof user !== "object") return false;
  if (typeof user.email_confirmed_at === "string" && user.email_confirmed_at.trim().length > 0) {
    return true;
  }
  if (typeof user.confirmed_at === "string" && user.confirmed_at.trim().length > 0) {
    return true;
  }
  return false;
}

/**
 * Validates whether the authenticated Supabase user authenticated with Google.
 * Allows when the user has a linked Google identity (identities[].provider === "google",
 * app_metadata.providers includes "google", or app_metadata.provider === "google").
 * Confirmed email is still required by isVerifiedAdminUser.
 * Email-only accounts stay blocked.
 */
export function hasAdminGoogleProvider(user: any): boolean {
  if (!user || typeof user !== "object") return false;
  const provider = user.app_metadata?.provider;
  if (provider === "google") return true;

  if (Array.isArray(user.app_metadata?.providers)) {
    if (user.app_metadata.providers.includes("google")) return true;
  }

  if (Array.isArray(user.identities) && user.identities.length > 0) {
    const hasGoogle = user.identities.some((id: any) => id?.provider === "google");
    if (hasGoogle) return true;
  }

  return false;
}
