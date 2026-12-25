import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

/**
 * The login bounce, 25 Dec 2026 05:42 IST.
 *
 * A returning reader's browser held `sb-szakevhxhwpeskidvtfs-auth-token.0/.1` from an expired session. GET /login
 * answered a redirect to /jobs - no form, no message - and the same cookie jar on /settings rendered "Log in / Get
 * started", so the app knew the session was dead while the one screen that could repair it bounced them away. Deleting
 * the two cookies made the form render.
 *
 * The cookie below is built the way @supabase/ssr writes it - `base64-` plus the base64url of the session JSON, split
 * across `.0`, `.1` - rather than hand-shaped, because a cell that approximates the shape proves nothing about the jar
 * a real reader carries. The decision under test is the middleware's: a stale cookie renders the form, and the feed
 * stays shut.
 */

const b64url = (text: string) => Buffer.from(text, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
const NAME = "sb-szakevhxhwpeskidvtfs-auth-token";

function cookieHeader(expiresAtSeconds: number, size = 40): string {
  const value = `base64-${b64url(
    JSON.stringify({
      access_token: "header.payload.signature",
      refresh_token: "refresh-token",
      expires_at: expiresAtSeconds,
      expires_in: 3600,
      token_type: "bearer",
      user: { id: "u-stale", email: "reader@example.com" },
    }),
  )}`;
  const parts: string[] = [];
  for (let i = 0, part = 0; i < value.length; i += size, part++) {
    parts.push(`${NAME}.${part}=${value.slice(i, i + size)}`);
  }
  return parts.join("; ");
}

const expired = () => Math.floor(Date.now() / 1000) - 60;
const request = (path: string, cookie: string) =>
  new NextRequest(new URL(`http://localhost${path}`), { headers: { cookie } });

describe("a stale-but-present session cookie (the login bounce)", () => {
  it("renders the sign-in form instead of bouncing the reader to /jobs", async () => {
    const res = await middleware(request("/login", cookieHeader(expired())));

    // The bounce was a redirect away from the only screen that can fix the session.
    expect(res.headers.get("location")).toBeNull();
    // And the form is what the request is answered with.
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("still keeps the feed shut, so the rule does not open the product to a stale cookie", async () => {
    const res = await middleware(request("/jobs", cookieHeader(expired())));

    const location = res.headers.get("location") || "";
    expect(location).toContain("/login");
    // The destination the reader was heading for is carried, so signing in returns them there rather than to a bare
    // feed - the redirect that already existed for a guest, unchanged by this rule.
    expect(decodeURIComponent(location)).toContain("returnTo=/jobs");
  });
});
