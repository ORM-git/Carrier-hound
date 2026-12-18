// @vitest-environment node
// Owner, 18 Dec (mam's list item 3): the existence check that lets /login say "Your account does not exist".
// It is an enumeration oracle by construction, so what is asserted here is its shape: it answers only for a
// well-formed address, it answers "no" only on a definite user_not_found, and everything else stays unknown.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const generateLink = vi.fn();
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { admin: { generateLink: (...a: any[]) => generateLink(...a) } } }),
}));

// The shared limiter is a network call in production; here it must not be.
const shared = vi.fn(async () => ({ allowed: true, retryAfter: 0 }));
vi.mock("@/lib/api/sharedRateLimit", () => ({ checkSharedRateLimit: (...a: any[]) => shared(...a) }));

import { POST } from "@/app/api/auth/account-exists/route";

const post = (body: any) =>
  POST(new Request("https://careermonke.com/api/auth/account-exists", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.9" },
    body: JSON.stringify(body),
  }) as any);

beforeEach(() => {
  generateLink.mockReset();
  shared.mockReset();
  shared.mockImplementation(async () => ({ allowed: true, retryAfter: 0 }));
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
});
afterEach(() => vi.clearAllMocks());

describe("the account-exists check", () => {
  it("answers true when the address resolves, and false only on a definite user_not_found", async () => {
    generateLink.mockResolvedValueOnce({ data: { properties: {} }, error: null });
    expect((await (await post({ email: "someone@example.com" })).json()).exists).toBe(true);

    generateLink.mockResolvedValueOnce({ data: null, error: { code: "user_not_found", message: "User not found" } });
    expect((await (await post({ email: "nobody@example.com" })).json()).exists).toBe(false);
  });

  it("stays unknown for any other error, so a failed lookup is never rendered as 'your account does not exist'", async () => {
    generateLink.mockResolvedValueOnce({ data: null, error: { code: "unexpected_failure", message: "boom" } });
    expect((await (await post({ email: "someone@example.com" })).json()).exists).toBe(null);

    generateLink.mockRejectedValueOnce(new Error("network"));
    expect((await (await post({ email: "someone@example.com" })).json()).exists).toBe(null);
  });

  it("never asks the question for a malformed address", async () => {
    expect((await (await post({ email: "not-an-email" })).json()).exists).toBe(null);
    expect((await (await post({})).json()).exists).toBe(null);
    expect(generateLink).not.toHaveBeenCalled();
  });

  it("is rate limited per client and per address, and a limit is a 429 rather than an answer", async () => {
    shared.mockResolvedValueOnce({ allowed: false, retryAfter: 120 });
    const res = await post({ email: "someone@example.com" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("120");
    expect(generateLink).not.toHaveBeenCalled();

    shared.mockResolvedValueOnce({ allowed: true, retryAfter: 0 });
    shared.mockResolvedValueOnce({ allowed: false, retryAfter: 60 });
    const addrLimited = await post({ email: "someone@example.com" });
    expect(addrLimited.status).toBe(429);
    // Two limits, two different keys: the client key and a hashed address key, never the raw address.
    const keys = shared.mock.calls.map((c: any[]) => String(c[0]));
    expect(keys.some((k) => k.startsWith("acct-exists:ip:"))).toBe(true);
    expect(keys.some((k) => k.startsWith("acct-exists:addr:"))).toBe(true);
    expect(keys.join(" ")).not.toContain("someone@example.com");
  });
});
