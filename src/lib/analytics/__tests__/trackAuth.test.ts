import { describe, expect, it } from "vitest";
import { readTrackSession } from "../trackAuth";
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
  it("keeps the consent gate before any send, and sends Bearer only when a token exists", () => {
    expect(src.indexOf("readCookieConsent()")).toBeGreaterThan(-1);
    expect(src.indexOf("readCookieConsent()")).toBeLessThan(src.indexOf("readTrackSession("));
    expect(src).toContain("Authorization: `Bearer ${session.accessToken}`");
    expect(src).toContain("!session?.accessToken && typeof navigator");
  });
});
