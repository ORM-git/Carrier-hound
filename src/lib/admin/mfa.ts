/**
 * Admin second factor (Backend sheet row "MFA / 2FA").
 *
 * Two pieces, both gated by ADMIN_REQUIRE_AAL2, which is OFF unless the owner turns it on:
 *
 *  1. Assurance level. Supabase puts `aal` in the access token: "aal1" when only the first factor was
 *     used, "aal2" once a verified factor was presented. When the flag is on, an admin session below
 *     aal2 is refused unless a recovery code is redeemed for that request.
 *
 *  2. Recovery codes. Enrolment issues single-use codes; only their SHA-256 hashes are configured
 *     (ADMIN_MFA_RECOVERY_CODE_HASHES), and ADMIN_MFA_RECOVERY_EXPIRES_AT bounds the whole set. A code
 *     substitutes for the factor and nothing else: the allow-list, the confirmed-email check and the
 *     Google identity requirement all run before this is ever consulted. Single use is claimed in the
 *     shared rate-limit store (one slot, long window), which is already the app's cross-instance
 *     counter, so a code cannot be replayed on another instance and no migration is needed.
 *
 * Failure modes, deliberately:
 *  - flag off  -> nothing changes; every check below is skipped.
 *  - no codes configured while the flag is on -> an aal1 session cannot use a recovery code. That is
 *    the safe direction: it fails closed on the factor rather than open.
 *  - shared store unavailable -> redeemRecoveryCode returns "unavailable" and the request is refused,
 *    because a store outage must never make a single-use code reusable.
 */

import { checkSharedRateLimitStrict } from "../api/sharedRateLimit";

export const ADMIN_REQUIRE_AAL2_ENV = "ADMIN_REQUIRE_AAL2";
export const RECOVERY_HASHES_ENV = "ADMIN_MFA_RECOVERY_CODE_HASHES";
export const RECOVERY_EXPIRES_ENV = "ADMIN_MFA_RECOVERY_EXPIRES_AT";
export const RECOVERY_HEADER = "x-admin-recovery-code";

/** Ten years: a redeemed code must never come back, and there is nothing to tune. */
const RECOVERY_CLAIM_WINDOW_SECONDS = 10 * 365 * 24 * 60 * 60;

export type AssuranceLevel = "aal1" | "aal2" | null;

type Env = Record<string, string | undefined>;

export function requiresSecondFactor(env: Env = process.env): boolean {
  return env[ADMIN_REQUIRE_AAL2_ENV] === "true";
}

function base64UrlDecode(input: string): string {
  const padded = input + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** The token's own assurance level, or null when the token is not a readable JWT with an aal claim. */
export function readAssuranceLevel(accessToken: string | null | undefined): AssuranceLevel {
  if (!accessToken) return null;
  const parts = accessToken.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(base64UrlDecode(parts[1]));
    const aal = typeof payload?.aal === "string" ? payload.aal.toLowerCase() : null;
    return aal === "aal1" || aal === "aal2" ? aal : null;
  } catch {
    return null;
  }
}

export function configuredRecoveryHashes(env: Env = process.env): string[] {
  return (env[RECOVERY_HASHES_ENV] || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

/** Epoch ms the configured codes stop being accepted, or null when no bound is set (treated as expired). */
export function recoveryCodesExpireAt(env: Env = process.env): number | null {
  const raw = (env[RECOVERY_EXPIRES_ENV] || "").trim();
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalize(code: string): string {
  return code.replace(/[\s-]/g, "").toLowerCase();
}

export async function hashRecoveryCode(code: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalize(code));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function equalInConstantTime(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type RecoveryResult =
  | { ok: true }
  | { ok: false; reason: "not_configured" | "expired" | "no_match" | "already_used" | "unavailable" };

/**
 * Redeems a recovery code for one request. Single use is claimed in the shared store; a successful
 * redemption cannot be repeated, and a store outage refuses rather than allows.
 */
export async function redeemRecoveryCode(
  code: string | null | undefined,
  opts: { env?: Env; now?: number } = {}
): Promise<RecoveryResult> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const trimmed = (code || "").trim();
  if (!trimmed) return { ok: false, reason: "no_match" };

  const hashes = configuredRecoveryHashes(env);
  if (hashes.length === 0) return { ok: false, reason: "not_configured" };

  const expiresAt = recoveryCodesExpireAt(env);
  if (expiresAt === null || now >= expiresAt) return { ok: false, reason: "expired" };

  const hash = await hashRecoveryCode(trimmed);
  const match = hashes.find((h) => equalInConstantTime(h, hash));
  if (!match) return { ok: false, reason: "no_match" };

  let claim;
  try {
    claim = await checkSharedRateLimitStrict(`admin-mfa-recovery:${match}`, 1, RECOVERY_CLAIM_WINDOW_SECONDS);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (!claim?.allowed) return { ok: false, reason: "already_used" };
  return { ok: true };
}

/** The whole gate in one place: true when this token may act as an admin. */
export async function secondFactorSatisfied(
  accessToken: string | null | undefined,
  recoveryCode: string | null | undefined,
  opts: { env?: Env; now?: number } = {}
): Promise<{ ok: boolean; reason?: string }> {
  if (!requiresSecondFactor(opts.env)) return { ok: true, reason: "not_required" };
  if (readAssuranceLevel(accessToken) === "aal2") return { ok: true, reason: "aal2" };
  const redeemed = await redeemRecoveryCode(recoveryCode, opts);
  return redeemed.ok ? { ok: true, reason: "recovery_code" } : { ok: false, reason: redeemed.reason };
}
