import { beforeEach, describe, expect, it, vi } from "vitest";

const signUp = vi.fn();
const createClient = vi.fn((..._a: unknown[]) => ({ auth: { signUp } }));
vi.mock("@supabase/supabase-js", () => ({ createClient: (...a: unknown[]) => createClient(...a) }));

import { POST } from "../route";

const post = (body: unknown) =>
  POST(new Request("https://cm.test/api/auth/signup", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "x-forwarded-for": "1.2.3.4" } }));
const good = { email: "a@b.co", password: "long-enough-pw", termsAccepted: true, emailRedirectTo: "https://cm.test/auth/callback?returnTo=%2Fonboarding" };

beforeEach(() => {
  signUp.mockReset();
  createClient.mockClear();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
});

describe("POST /api/auth/signup", () => {
  it.each([[undefined], [false], ["true"], [1]])("refuses with 400 and never calls Supabase when termsAccepted is %j", async (v) => {
    const res = await post({ ...good, termsAccepted: v });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("terms_not_accepted");
    expect(signUp).not.toHaveBeenCalled();
  });

  it("rejects invalid json, bad email, short password and a foreign redirect", async () => {
    expect((await post("{nope")).status).toBe(400);
    expect((await post({ ...good, email: "nope" })).status).toBe(400);
    expect((await post({ ...good, password: "short" })).status).toBe(400);
    expect((await post({ ...good, emailRedirectTo: "https://evil.example/cb" })).status).toBe(400);
    expect(signUp).not.toHaveBeenCalled();
  });

  it("signs up with consent recorded in metadata and returns the session shape", async () => {
    signUp.mockResolvedValue({ data: { user: { id: "u1", identities: [{}] }, session: { access_token: "a", refresh_token: "r", extra: "x" } }, error: null });
    const res = await post(good);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: "u1", identities: [{}] }, session: { access_token: "a", refresh_token: "r" } });
    const arg = signUp.mock.calls[0][0];
    expect(arg.email).toBe("a@b.co");
    expect(arg.options.emailRedirectTo).toBe(good.emailRedirectTo);
    expect(arg.options.data.terms_version).toBeTruthy();
    expect(Date.parse(arg.options.data.terms_accepted_at)).not.toBeNaN();
    expect((createClient.mock.calls[0][2] as any).global.headers["x-forwarded-for"]).toBe("1.2.3.4");
  });

  it("prefers cf-connecting-ip over x-forwarded-for for the forwarded visitor IP", async () => {
    signUp.mockResolvedValue({ data: { user: { id: "u1", identities: [{}] }, session: null }, error: null });
    await POST(new Request("https://cm.test/api/auth/signup", { method: "POST", body: JSON.stringify(good), headers: { "x-forwarded-for": "1.2.3.4", "cf-connecting-ip": "5.6.7.8" } }));
    expect((createClient.mock.calls[0][2] as any).global.headers["x-forwarded-for"]).toBe("5.6.7.8");
  });

  it("passes Supabase errors through with their code and status", async () => {
    signUp.mockResolvedValue({ data: { user: null, session: null }, error: { code: "weak_password", status: 422, message: "weak" } });
    const res = await post(good);
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("weak_password");
  });
});
