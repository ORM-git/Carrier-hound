import { NextResponse } from "next/server";
import { TERMS_VERSION } from "@/lib/auth/terms";

export const runtime = "edge";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const MAX_BODY_BYTES = 1024;

function fail(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, status, message } }, { status, headers: NO_STORE });
}

/**
 * Records that the signed-in user accepted the Terms and Privacy Policy (Google and other non-email signups).
 * The caller is identified only by their own bearer token: the token is sent to Supabase, which both resolves
 * the user and writes that user's own metadata. No body field names a user, and no service role is used.
 * Refuses (400) unless termsAccepted === true. An existing acceptance time is kept.
 */
export async function POST(req: Request) {
  try {
    const authHeader = req.headers.get("authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return fail(401, "unauthorized", "Please sign in again.");
    const token = authHeader.slice(7).trim();
    if (!token) return fail(401, "unauthorized", "Please sign in again.");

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

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anon) return fail(500, "server_misconfigured", "Something went wrong. Please try again.");
    const base = url.replace(/\/$/, "");
    const headers = { apikey: anon, Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const current = await fetch(`${base}/auth/v1/user`, { headers });
    if (current.status === 401 || current.status === 403) return fail(401, "unauthorized", "Please sign in again.");
    if (!current.ok) return fail(502, "upstream_failed", "Something went wrong. Please try again.");
    const user: any = await current.json().catch(() => null);
    const existing = user?.user_metadata?.terms_accepted_at;
    if (typeof existing === "string" && existing) {
      return NextResponse.json({ ok: true, alreadyAccepted: true }, { headers: NO_STORE });
    }

    const res = await fetch(`${base}/auth/v1/user`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ data: { terms_accepted_at: new Date().toISOString(), terms_version: TERMS_VERSION } }),
    });
    if (res.status === 401 || res.status === 403) return fail(401, "unauthorized", "Please sign in again.");
    if (!res.ok) return fail(502, "upstream_failed", "Something went wrong. Please try again.");
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  } catch {
    return fail(500, "accept_terms_failed", "Something went wrong. Please try again.");
  }
}
