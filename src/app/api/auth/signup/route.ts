import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getClientIpFromRequest } from "@/lib/ai/serviceHandler";
import { validateEmail, validateNewPassword } from "@/lib/auth/passwordAuth";
import { TERMS_VERSION } from "@/lib/auth/terms";
import {
  SIGNUP_DESTINATION_COOKIE,
  SIGNUP_DESTINATION_MAX_AGE_SECONDS,
  signupDestinationFromRedirect,
} from "@/lib/auth/signupDestination";
import { runtimeFlagOn } from "@/lib/flags/flagOverrides";
import { platformPausedResponse } from "@/lib/flags/platformPause";

export const runtime = "edge";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const MAX_BODY_BYTES = 4096;

function fail(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, status, message } }, { status, headers: NO_STORE });
}

/**
 * Email + password signup with server-enforced consent. Owner order 6 Dec: signup must not proceed unless the
 * user confirmed they read the Terms and Privacy Policy. Refuses (400) unless termsAccepted === true, then signs
 * the user up with the public anon key (same as the browser did) and records when and which version was accepted
 * in the user's metadata. Same response shape the page already handled from supabase.auth.signUp.
 */
export async function POST(req: Request) {
  // Platform kill switch (admin, runtime). Fail-open: a flag read problem leaves signup open.
  if (await runtimeFlagOn("PLATFORM_SIGNUPS_PAUSED")) return platformPausedResponse("PLATFORM_SIGNUPS_PAUSED");
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return fail(413, "payload_too_large", "Request too large.");
    let body: any = null;
    try {
      body = JSON.parse(raw);
    } catch {
      return fail(400, "bad_request", "Invalid request.");
    }
    if (!body || typeof body !== "object") return fail(400, "bad_request", "Invalid request.");

    if (body.termsAccepted !== true) {
      return fail(400, "terms_not_accepted", "Please confirm you have read the Terms & Conditions and Privacy Policy.");
    }
    const email = typeof body.email === "string" ? body.email.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (validateEmail(email) || validateNewPassword(password) || password.length > 256) {
      return fail(400, "validation_failed", "Please check your email and password.");
    }

    // The verification link may only point back at this site.
    let emailRedirectTo: string | undefined;
    if (typeof body.emailRedirectTo === "string" && body.emailRedirectTo) {
      try {
        const target = new URL(body.emailRedirectTo);
        if (target.origin !== new URL(req.url).origin) return fail(400, "bad_redirect", "Invalid request.");
        emailRedirectTo = target.toString();
      } catch {
        return fail(400, "bad_redirect", "Invalid request.");
      }
    }

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anon) return fail(500, "server_misconfigured", "Something went wrong. Please try again.");

    // Forward the visitor's IP so Supabase's own per-IP signup limits stay per visitor, not per server.
    const ip = getClientIpFromRequest(req);
    const supabase = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: ip && ip !== "anonymous-client" ? { headers: { "x-forwarded-for": ip } } : undefined,
    });
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo,
        data: { terms_accepted_at: new Date().toISOString(), terms_version: TERMS_VERSION },
      },
    });
    if (error) {
      const status = typeof error.status === "number" && error.status >= 400 ? error.status : 400;
      return NextResponse.json({ error: { code: error.code, status, message: error.message } }, { status, headers: NO_STORE });
    }
    const response = NextResponse.json(
      {
        user: data.user ? { id: data.user.id, identities: data.user.identities ?? undefined } : null,
        session: data.session ? { access_token: data.session.access_token, refresh_token: data.session.refresh_token } : null,
      },
      { headers: NO_STORE }
    );
    // Owner walk, 19 Dec 2026: the destination this sign-up is for rides in a cookie too, because the emailed link can
    // come back without it (src/lib/auth/signupDestination.ts). Written only when a confirmation email is actually
    // going out - a project with confirmation off answers with a session and the browser goes straight to the callback.
    const destination = signupDestinationFromRedirect(emailRedirectTo);
    if (!data.session && destination) {
      // The raw destination, not a pre-encoded one: the cookie layer encodes what it writes, and encoding here as
      // well is what shipped a double-encoded value on 19 Dec (see the reader in src/lib/auth/signupDestination.ts).
      response.cookies.set(SIGNUP_DESTINATION_COOKIE, destination, {
        path: "/",
        maxAge: SIGNUP_DESTINATION_MAX_AGE_SECONDS,
        sameSite: "lax",
        httpOnly: false,
        secure: true,
      });
    }
    return response;
  } catch {
    return fail(500, "signup_failed", "Something went wrong. Please try again.");
  }
}
