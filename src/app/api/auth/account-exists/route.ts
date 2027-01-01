import { NextResponse } from "next/server";
import { createErrorResponse } from "@/lib/api/errorResponse";
import { createClient } from "@supabase/supabase-js";
import { getClientIpFromRequest, checkRateLimit } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimit } from "@/lib/api/sharedRateLimit";
import { validateEmail } from "@/lib/auth/passwordAuth";
import { readRuntimeEnv } from "@/lib/env/runtimeEnv";

export const runtime = "edge";

/**
 * POST /api/auth/account-exists - does this address have an account?
 *
 * Owner, 18 Dec (mam's list item 3): the login page must be able to say "Your account does not exist" with a way
 * to create one, instead of telling someone who signed up with Google that their password is wrong with no path
 * forward. That needs a server-side existence check, which is an account-enumeration oracle by construction.
 *
 * The decision to ship it rests on what already answers the same question: /api/auth/signup tells anyone with one
 * POST whether an address has an account (GoTrue returns an obfuscated user with an empty `identities` array), and
 * the login page already says it for unverified addresses through its verify-your-email message. This consolidates
 * an existing leak; it does not open a new one. The wrong-password message on a verified address stays generic, and
 * that is the case the owner chose to keep quiet.
 *
 * Two things make it a slower oracle than signup, not a faster one:
 *   * It answers only after a sign-in attempt has already failed. The caller cannot ask it cold.
 *   * It is rate limited per address AND per client, both keyed on a hash so no raw address is stored in the
 *     limiter: 3 attempts per address and 10 per client in any 15 minutes. A person who mistypes a password three
 *     times in a quarter of an hour is already being told to slow down by the sign-in path itself.
 *
 * Fails closed: any error that is not a definite "no such user" answers `exists: null`, and the page keeps the
 * generic message. An unknown answer must never be rendered as "your account does not exist".
 */

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

/** Per address, per 15 minutes. A human typo path is three attempts at most. */
const ADDRESS_LIMIT = { maxRequests: 3, windowSeconds: 900 } as const;
/** Per client IP, per 15 minutes. Generous enough for one household or office, useless for a scraper. */
const CLIENT_LIMIT = { maxRequests: 10, windowSeconds: 900 } as const;

const addressStore = new Map<string, { count: number; resetAt: number }>();
const clientStore = new Map<string, { count: number; resetAt: number }>();

function answer(exists: boolean | null) {
  return NextResponse.json({ exists }, { headers: NO_STORE });
}

function rateLimited(retryAfter: number) {
  // The canonical shape (docs/error-shape.md): a non-empty string `error`, with `code` and `retryAfter` as the
  // sanctioned extras for a 429. The first version nested an object under `error`, which the guard rejects - a
  // limit that answers in a shape no other route uses is a client bug waiting to happen.
  return createErrorResponse(429, "Too many attempts. Please wait a few minutes and try again.", {
    code: "rate_limited",
    retryAfter,
    headers: { ...NO_STORE, "Retry-After": String(retryAfter) },
  });
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function POST(req: Request) {
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return answer(null);
  }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  // A malformed address is not an account question, and answering it would only widen the oracle.
  if (!email || validateEmail(email)) return answer(null);

  const clientIp = getClientIpFromRequest(req);
  const clientLimit = await checkSharedRateLimit(
    `acct-exists:ip:${clientIp}`,
    CLIENT_LIMIT.maxRequests,
    CLIENT_LIMIT.windowSeconds,
    () => checkRateLimit(clientIp, clientStore, CLIENT_LIMIT.maxRequests, CLIENT_LIMIT.windowSeconds * 1000)
  );
  if (!clientLimit.allowed) return rateLimited(clientLimit.retryAfter ?? 60);

  const addressKey = await sha256Hex(email);
  const addressLimit = await checkSharedRateLimit(
    `acct-exists:addr:${addressKey}`,
    ADDRESS_LIMIT.maxRequests,
    ADDRESS_LIMIT.windowSeconds,
    () => checkRateLimit(addressKey, addressStore, ADDRESS_LIMIT.maxRequests, ADDRESS_LIMIT.windowSeconds * 1000)
  );
  if (!addressLimit.allowed) return rateLimited(addressLimit.retryAfter ?? 60);

  const url = readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL") || readRuntimeEnv("SUPABASE_URL");
  const serviceKey = readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY");
  // No service key means no admin lookup, which means no answer. The page keeps its generic message.
  if (!url || !serviceKey) return answer(null);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  try {
    // generateLink builds a link and sends nothing; against an address with no account GoTrue answers
    // "User not found", which is the one answer this route is allowed to act on.
    const { error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (!error) return answer(true);
    const code = String((error as { code?: string }).code ?? "");
    const message = String(error.message ?? "").toLowerCase();
    if (code === "user_not_found" || message.includes("user not found")) return answer(false);
    return answer(null);
  } catch {
    return answer(null);
  }
}
