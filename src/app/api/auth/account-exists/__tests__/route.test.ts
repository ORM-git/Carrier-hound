// @vitest-environment node
// Owner, 18 Dec (mam's list item 3): the existence check that lets /login say "Your account does not exist".
// It is an enumeration oracle by construction, so what is asserted here is its shape: it answers only for a
// well-formed address, it answers "no" only on a definite user_not_found, and everything else stays unknown.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Typed as a one-argument call, which is how the route uses it: a spread of `any[]` into a bare vi.fn() is what
// TS2556 rejects, and vitest never sees it because it strips types rather than checking them.
const generateLink = vi.fn(async (_args: { type: string; email: string }) => ({ data: null, error: null }) as any);
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { admin: { generateLink: (args: { type: string; email: string }) => generateLink(args) } } }),
}));

// The shared limiter is a network call in production; here it must not be.
// Rest-parameterised so a mockImplementation that takes the limiter's real four arguments is assignable: the
// loose four-argument arrow was TS2345 against a mock declared with none.
const shared = vi.fn(async (..._args: any[]) => ({ allowed: true, retryAfter: 0 }));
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

  it("calls the limiter with the numbers that were approved, not just some numbers", async () => {
    generateLink.mockResolvedValue({ data: {}, error: null });
    await post({ email: "numbers@example.com" });
    const calls = shared.mock.calls as any[];
    const client = calls.find((c) => String(c[0]).startsWith("acct-exists:ip:"));
    const address = calls.find((c) => String(c[0]).startsWith("acct-exists:addr:"));
    // Keeper, 18 Dec: widening these to 300 left every test green, so the limits were a comment. These two
    // assertions are what make them a constraint.
    expect([client?.[1], client?.[2]]).toEqual([10, 900]);
    expect([address?.[1], address?.[2]]).toEqual([3, 900]);
  });

  it("counts through the local fallback when the shared limiter is unavailable, and refuses on the numbers", async () => {
    generateLink.mockResolvedValue({ data: {}, error: null });
    // The shared limiter hands its own work to the thunk it is given: this is the path production takes when Redis
    // is down, and until now nothing exercised it.
    shared.mockImplementation(async (_key: string, _max: number, _win: number, fallback: () => any) => fallback());

    // 3 per address: the fourth is refused, with the retry the limiter computed.
    const answers: number[] = [];
    for (let i = 0; i < 4; i++) answers.push((await post({ email: "fallback-address@example.com" })).status);
    expect(answers).toEqual([200, 200, 200, 429]);
    const refused = await post({ email: "fallback-address@example.com" });
    expect(refused.headers.get("retry-after")).toBeTruthy();

    // 10 per client: a different address from the same IP still runs out, because the client key is the IP.
    for (let i = 0; i < 6; i++) await post({ email: `fallback-${i}@example.com` });
    const last = await post({ email: "fallback-last@example.com" });
    expect(last.status).toBe(429);
  });
});
