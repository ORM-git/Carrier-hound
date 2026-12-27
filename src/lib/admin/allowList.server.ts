import { hasAdminGoogleProvider, isUserEmailVerified } from "./constants";

/**
 * The admin allow-list. This module holds the only copy of the admin address, so it must never reach the
 * browser. The `.server.ts` suffix marks the intent, and
 * src/lib/__tests__/security/adminAllowListClientBoundary.test.ts walks every "use client" import graph and
 * fails if any path reaches this file. (The `server-only` package would be a build-time guard, but it throws
 * under the plain-Node scripts in scripts/test-admin-*.ts, so the boundary lives in the test instead.)
 *
 * Anything that needs these must be server code (route handlers, middleware, server components, scripts).
 * The client asks /api/admin/me for the verdict and gets a boolean plus the signed-in admin's own address,
 * never this list.
 */
export const ADMIN_EMAIL = "xbsuryakant@gmail.com";

export const ADMIN_EMAIL_LIST: readonly string[] = [ADMIN_EMAIL];

/**
 * Returns the normalized (lowercase) set of allowed admin emails.
 * Always includes ADMIN_EMAIL and any comma-separated addresses in ADMIN_EMAILS.
 */
export function getAdminEmailSet(): Set<string> {
  const emails = new Set<string>(
    ADMIN_EMAIL_LIST.map((e) => e.trim().toLowerCase()).filter(Boolean)
  );
  const rawEnv =
    typeof process !== "undefined" && process?.env?.ADMIN_EMAILS
      ? process.env.ADMIN_EMAILS
      : "";
  if (rawEnv) {
    for (const part of rawEnv.split(",")) {
      const normalized = part.trim().toLowerCase();
      if (normalized) {
        emails.add(normalized);
      }
    }
  }
  return emails;
}

export function isEmailInAdminList(email?: string | null): boolean {
  if (!email || typeof email !== "string") return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return getAdminEmailSet().has(normalized);
}

/**
 * Server-side admin check:
 * - user's email must be in the admin list
 * - email_confirmed_at / confirmed_at must be set (never user_metadata)
 * - app_metadata provider/providers (or identities) must include google
 */
export function isVerifiedAdminUser(user: any): boolean {
  if (!user) return false;
  return (
    isEmailInAdminList(user.email) &&
    isUserEmailVerified(user) &&
    hasAdminGoogleProvider(user)
  );
}
