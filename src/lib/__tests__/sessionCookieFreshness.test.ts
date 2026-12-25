import { describe, expect, it } from "vitest";
import { readSessionCookieFreshness } from "@/lib/auth/sessionCookieFreshness";

// Row: the login bounce (25 Dec 2026). A returning reader carried an expired session cookie and /login answered a
// redirect to /jobs instead of the form, so the one screen that could repair the session was the one they could not
// reach. The decision this file pins is the small one underneath it: does the cookie say it is still alive?
//
// The shape is the one @supabase/ssr writes: `base64-` followed by the base64url of the session JSON, split across
// `<name>.0`, `<name>.1` ... when it is long. The values below are built that way rather than hand-shaped, so a change
// in the encoding shows up here rather than in production.

const b64url = (text: string) => Buffer.from(text, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
const sessionValue = (session: Record<string, unknown>) => `base64-${b64url(JSON.stringify(session))}`;
const chunked = (name: string, session: Record<string, unknown>, size = 40) => {
  const value = sessionValue(session);
  const out: Array<{ name: string; value: string }> = [];
  for (let i = 0, part = 0; i < value.length; i += size, part++) {
    out.push({ name: `${name}.${part}`, value: value.slice(i, i + size) });
  }
  return out;
};
const NAME = "sb-szakevhxhwpeskidvtfs-auth-token";
const NOW = Date.parse("2026-12-25T05:42:00Z");
const session = (expiresAtMs: number) => ({
  access_token: "header.payload.signature",
  refresh_token: "refresh",
  expires_at: Math.floor(expiresAtMs / 1000),
  expires_in: 3600,
  token_type: "bearer",
  user: { id: "u1", email: "reader@example.com" },
});

describe("readSessionCookieFreshness (the login bounce, 25 Dec)", () => {
  it("reads a live session as not expired", () => {
    const freshness = readSessionCookieFreshness(chunked(NAME, session(NOW + 3_600_000)), NOW);
    expect(freshness.present).toBe(true);
    expect(freshness.expired).toBe(false);
    expect(freshness.expiresAt).toBe(Math.floor((NOW + 3_600_000) / 1000) * 1000);
  });

  it("reads the expired cookie a returning reader actually carries, in its chunked form", () => {
    const freshness = readSessionCookieFreshness(chunked(NAME, session(NOW - 60_000)), NOW);
    expect(freshness.present).toBe(true);
    expect(freshness.expired).toBe(true);
  });

  it("reads a single-cookie session the same way, because not every jar splits it", () => {
    const single = [{ name: NAME, value: sessionValue(session(NOW - 1)) }];
    expect(readSessionCookieFreshness(single, NOW).expired).toBe(true);
  });

  it("joins the chunks in index order, not in the order the jar happens to list them", () => {
    const parts = chunked(NAME, session(NOW + 60_000), 25);
    const reversed = [...parts].reverse();
    const freshness = readSessionCookieFreshness(reversed, NOW);
    expect(freshness.present).toBe(true);
    expect(freshness.expired).toBe(false);
  });

  it("says nothing is there when no session cookie is", () => {
    expect(readSessionCookieFreshness([{ name: "cm_theme", value: "dark" }], NOW)).toEqual({
      present: false,
      expired: false,
      expiresAt: null,
    });
  });

  it("does not call an unreadable cookie expired, because a shape this file does not know must not lock a reader out", () => {
    const freshness = readSessionCookieFreshness([{ name: NAME, value: "not-a-session" }], NOW);
    expect(freshness.present).toBe(true);
    expect(freshness.expired).toBe(false);
  });
});
