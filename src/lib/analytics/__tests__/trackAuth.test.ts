import { describe, expect, it } from "vitest";
import { readCookieTrackSession, readCookieUserEmail, readTrackSession } from "../trackAuth";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const store = (o: Record<string, string>) => ({ length: Object.keys(o).length, key: (i: number) => Object.keys(o)[i] ?? null, getItem: (k: string) => o[k] ?? null });
const NOW = Date.parse("2026-12-02T10:00:00Z");

describe("readTrackSession", () => {
  it("returns user id and access token for a live session", () => {
    const s = readTrackSession(store({ "sb-abc-auth-token": JSON.stringify({ user: { id: "u1" }, access_token: "tok", expires_at: NOW / 1000 + 600 }) }), NOW);
    expect(s).toEqual({ userId: "u1", accessToken: "tok" });
  });
  it("keeps the user id but drops an expired token", () => {
    const s = readTrackSession(store({ "sb-abc-auth-token": JSON.stringify({ user: { id: "u1" }, access_token: "tok", expires_at: NOW / 1000 - 5 }) }), NOW);
    expect(s).toEqual({ userId: "u1", accessToken: null });
  });
  it("no token field gives a null token; no session gives null; malformed and unrelated keys are ignored", () => {
    expect(readTrackSession(store({ "sb-x-auth-token": JSON.stringify({ user: { id: "u2" } }) }), NOW)).toEqual({ userId: "u2", accessToken: null });
    expect(readTrackSession(store({}), NOW)).toBeNull();
    expect(readTrackSession(store({ "sb-x-auth-token": "{bad", other: "x", "sb-y-auth-token": JSON.stringify({}) }), NOW)).toBeNull();
  });
});

describe("PageViewTracker wiring", () => {
  const src = readFileSync(join(process.cwd(), "src/components/analytics/PageViewTracker.tsx"), "utf8");
  // Owner, 11 Dec: the page view no longer sends its own request - it queues with the web-vitals metrics so a load
  // issues one /api/track instead of six. The consent gate still comes before anything is read or queued, and the
  // session token is attached by the queue at flush time (see trackQueueAuth.test.ts).
  it("records a signed-in reader without consent, keeps guests gated, and queues rather than sends", () => {
    // Owner, 31 Dec 2026: "Fix it so you are sure that 499 came" - a paying account showed zero activity because
    // its browser never pressed OK on the notice. Signed-in readers are recorded; guests are still gated.
    expect(src.indexOf("readCookieConsent()")).toBeGreaterThan(-1);
    expect(src).toContain("!readCookieConsent() && !userId");
    expect(src).toContain("enqueueTrackEvent(");
    expect(src).not.toContain('fetch("/api/track"');
    expect(src).not.toContain('navigator.sendBeacon("/api/track"');
  });
});

describe("readCookieUserEmail", () => {
  const sess = JSON.stringify({ user: { id: "u1", email: "qa@example.org" } });
  const b64 = "base64-" + Buffer.from(sess).toString("base64url");

  it("reads the email synchronously from combined and chunked auth cookies", () => {
    expect(readCookieUserEmail(`sb-ref-auth-token=${b64}`)).toBe("qa@example.org");
    const h = Math.floor(b64.length / 2);
    expect(readCookieUserEmail(`sb-ref-auth-token.1=${b64.slice(h)}; sb-ref-auth-token.0=${b64.slice(0, h)}`)).toBe("qa@example.org");
  });

  it("returns null for a missing, malformed, or email-less cookie", () => {
    const emailLess = "base64-" + Buffer.from(JSON.stringify({ user: { id: "u1" } })).toString("base64url");
    expect(readCookieUserEmail("a=1")).toBeNull();
    expect(readCookieUserEmail("sb-ref-auth-token=not-a-session")).toBeNull();
    expect(readCookieUserEmail(`sb-ref-auth-token=${emailLess}`)).toBeNull();
  });
});

describe("readCookieTrackSession", () => {
  const sess = JSON.stringify({ user: { id: "u1", last_sign_in_at: "2026-12-06T05:00:00Z" }, access_token: "tok", expires_at: NOW / 1000 + 600 });
  const b64 = "base64-" + Buffer.from(sess).toString("base64url");
  it("reads a combined base64 cookie", () => {
    expect(readCookieTrackSession(`a=1; sb-ref-auth-token=${b64}`, NOW)).toMatchObject({ userId: "u1", accessToken: "tok", lastSignInAt: "2026-12-06T05:00:00Z" });
  });
  it("reads a chunked cookie in order, and plain JSON", () => {
    const h = Math.floor(b64.length / 2);
    expect(readCookieTrackSession(`sb-ref-auth-token.1=${b64.slice(h)}; sb-ref-auth-token.0=${b64.slice(0, h)}`, NOW)?.accessToken).toBe("tok");
    expect(readCookieTrackSession(`sb-ref-auth-token=${encodeURIComponent(sess)}`, NOW)?.userId).toBe("u1");
  });
  it("returns null with no cookie, garbage, or an expired token", () => {
    expect(readCookieTrackSession("a=1", NOW)).toBeNull();
    expect(readCookieTrackSession("sb-ref-auth-token=zzz", NOW)).toBeNull();
    expect(readCookieTrackSession(`sb-ref-auth-token=${b64}`, NOW + 3600_000)?.accessToken).toBeNull();
  });
});
