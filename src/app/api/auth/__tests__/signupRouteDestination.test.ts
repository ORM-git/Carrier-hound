/**
 * The sign-up destination cookie, as it is actually stored.
 *
 * Owner walk, 19 Dec 2026 on the live build: the route pre-encoded the destination and the cookie layer encoded it
 * again, so the browser held %252Fdemo%253Fdemo%253D1, one decode left %2Fdemo%3Fdemo%3D1, the same-site check
 * rejected it and the reader went to /jobs instead of the category screen. The existing tests missed it because they
 * only ever read a value they had written themselves; this one reads the Set-Cookie header the route really emits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      signUp: async () => ({ data: { user: { id: "u-1", identities: [{}] }, session: null }, error: null }),
    },
  }),
}));
vi.mock("@/lib/ai/serviceHandler", () => ({ getClientIpFromRequest: () => "203.0.113.9" }));
vi.mock("@/lib/flags/flagOverrides", () => ({ runtimeFlagOn: async () => false }));

import { readSignupDestination, SIGNUP_DESTINATION_COOKIE } from "@/lib/auth/signupDestination";

const env = { ...process.env };

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fixture-anon-key";
});

afterEach(() => {
  process.env = { ...env };
});

async function signUpAndReadCookie(emailRedirectTo: string): Promise<string> {
  const { POST } = await import("../signup/route");
  const res = await POST(
    new Request("https://careermonke.com/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "walk@example.test",
        password: "correct-horse-battery",
        termsAccepted: true,
        emailRedirectTo,
      }),
    })
  );
  const header = res.headers.get("set-cookie") || "";
  const match = new RegExp(`${SIGNUP_DESTINATION_COOKIE}=([^;]*)`).exec(header);
  return match ? match[1] : "";
}

describe("the destination cookie the sign-up route writes", () => {
  it("is stored as the destination encoded once, not twice", async () => {
    const stored = await signUpAndReadCookie(
      "https://careermonke.com/auth/callback?returnTo=%2Fdemo%3Fdemo%3D1"
    );
    expect(stored).not.toBe("");
    // Exactly one decode gives the destination back: that is the round trip the browser performs when it stores the
    // value and the page reads document.cookie. A double-encoded value fails here, which is what shipped on 19 Dec.
    expect(decodeURIComponent(stored)).toBe("/demo?demo=1");
    // And the reader agrees, from the same string the browser would hold.
    expect(readSignupDestination(`${SIGNUP_DESTINATION_COOKIE}=${stored}`)).toBe("/demo?demo=1");
  });

  it("writes nothing when the redirect carries no destination", async () => {
    const stored = await signUpAndReadCookie("https://careermonke.com/auth/callback");
    expect(stored).toBe("");
  });
});
