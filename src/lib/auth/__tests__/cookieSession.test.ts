// The session cookie reader, on its own (22 Dec 2026).
//
// The first version of the cookie-identity fix resolved the cookie through a second Supabase client and worked in
// tests while resolving nothing on the live build: a real browser's session is larger than one cookie, so it arrives
// as `sb-<ref>-auth-token.0` and `.1`, and the reader never saw it. These cells are the ones that fail without the
// reassembly - they are the reason the fix is a token extractor rather than a second client.
import { describe, expect, it } from "vitest";
import { hasSessionCookie, readSessionCookieToken } from "../cookieSession";

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.access-token-for-u-pro.sig";
const SESSION = JSON.stringify({ access_token: TOKEN, refresh_token: "refresh-token", expires_in: 3600, user: { id: "u-pro" } });
const b64url = (text: string) => Buffer.from(text, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const ENCODED = "base64-" + b64url(SESSION);
const req = (cookie?: string) => new Request("https://x.test/api/jobs/recommended", cookie ? { headers: { cookie } } : undefined);

describe("readSessionCookieToken", () => {
  it("reads the whole session out of one cookie", () => {
    expect(readSessionCookieToken(req(`sb-abc-auth-token=${ENCODED}`))).toBe(TOKEN);
  });

  it("reassembles a chunked session, which is what a real browser sends", () => {
    const mid = Math.floor(ENCODED.length / 2);
    const cookie = `sb-abc-auth-token.0=${ENCODED.slice(0, mid)}; sb-abc-auth-token.1=${ENCODED.slice(mid)}`;
    expect(readSessionCookieToken(req(cookie))).toBe(TOKEN);
  });

  it("orders chunks by their suffix, not by the order the header lists them", () => {
    // A cookie header is an unordered set; the `.N` suffix is the only ordering there is. Joining in header order would
    // produce JSON that does not parse, which is a session read as none.
    const mid = Math.floor(ENCODED.length / 2);
    const cookie = `sb-abc-auth-token.1=${ENCODED.slice(mid)}; sb-abc-auth-token.0=${ENCODED.slice(0, mid)}`;
    expect(readSessionCookieToken(req(cookie))).toBe(TOKEN);
  });

  it("reads a three-chunk session", () => {
    const third = Math.floor(ENCODED.length / 3);
    const cookie = `sb-abc-auth-token.0=${ENCODED.slice(0, third)}; sb-abc-auth-token.1=${ENCODED.slice(third, third * 2)}; sb-abc-auth-token.2=${ENCODED.slice(third * 2)}`;
    expect(readSessionCookieToken(req(cookie))).toBe(TOKEN);
  });

  it("answers null for a chunk set with a hole in it, never a partial session", () => {
    const mid = Math.floor(ENCODED.length / 2);
    expect(readSessionCookieToken(req(`sb-abc-auth-token.0=${ENCODED.slice(0, mid)}; sb-abc-auth-token.2=${ENCODED.slice(mid)}`))).toBeNull();
  });

  it("answers null for a chunk set that does not start at .0", () => {
    expect(readSessionCookieToken(req(`sb-abc-auth-token.1=${ENCODED}`))).toBeNull();
  });

  it("reads a URI-encoded session, the older shape", () => {
    expect(readSessionCookieToken(req(`sb-abc-auth-token=${encodeURIComponent(SESSION)}`))).toBe(TOKEN);
  });

  it("ignores the neighbouring keys that are not sessions", () => {
    const cookie = `sb-abc-auth-token-code-verifier=xyz; sb-abc-auth-token=${ENCODED}`;
    expect(readSessionCookieToken(req(cookie))).toBe(TOKEN);
    expect(readSessionCookieToken(req("sb-abc-auth-token-code-verifier=xyz"))).toBeNull();
  });

  it("answers null for anything it cannot read, rather than guessing", () => {
    expect(readSessionCookieToken(req())).toBeNull();
    expect(readSessionCookieToken(req("other=1"))).toBeNull();
    expect(readSessionCookieToken(req("sb-abc-auth-token=not-a-session"))).toBeNull();
    expect(readSessionCookieToken(req(`sb-abc-auth-token=base64-${b64url(JSON.stringify({ refresh_token: "r" }))}`))).toBeNull();
  });

  it("says whether a session cookie is present at all", () => {
    expect(hasSessionCookie(req(`sb-abc-auth-token=${ENCODED}`))).toBe(true);
    expect(hasSessionCookie(req("sb-abc-auth-token.0=x"))).toBe(true);
    expect(hasSessionCookie(req("other=1"))).toBe(false);
    expect(hasSessionCookie(req())).toBe(false);
  });
});
