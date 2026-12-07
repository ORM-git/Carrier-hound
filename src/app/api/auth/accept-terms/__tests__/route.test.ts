import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/auth/accept-terms/route";
import { TERMS_VERSION } from "@/lib/auth/terms";

const URL_ = "https://sb.test";
const post = (body: unknown, headers: Record<string, string> = { authorization: "Bearer user-token" }) =>
  POST(new Request("http://localhost/api/auth/accept-terms", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));

let calls: Array<{ url: string; init?: RequestInit }>;
const stub = (get: Response, put: Response = new Response("{}", { status: 200 })) =>
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return (init?.method === "PUT" ? put : get).clone();
  }));

beforeEach(() => {
  calls = [];
  process.env.NEXT_PUBLIC_SUPABASE_URL = URL_;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-must-never-be-used";
});
afterEach(() => vi.unstubAllGlobals());

describe("POST /api/auth/accept-terms", () => {
  it("needs a bearer token", async () => {
    stub(new Response("{}"));
    expect((await post({ termsAccepted: true }, {})).status).toBe(401);
    expect((await post({ termsAccepted: true }, { authorization: "Bearer " })).status).toBe(401);
    expect(calls).toHaveLength(0);
  });
  it("refuses unless termsAccepted is exactly true", async () => {
    stub(new Response("{}"));
    for (const body of [{}, { termsAccepted: "true" }, { termsAccepted: false }, [], "nope"]) {
      const res = await post(body as never);
      expect(res.status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });
  it("writes the caller's own metadata with only their token and the anon key (no service role, no user id from the body)", async () => {
    stub(new Response(JSON.stringify({ id: "u1", user_metadata: {} }), { status: 200 }));
    const res = await post({ termsAccepted: true, userId: "someone-else", user_id: "x" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(calls.map((c) => c.init?.method ?? "GET")).toEqual(["GET", "PUT"]);
    for (const c of calls) {
      expect(c.url).toBe(`${URL_}/auth/v1/user`);
      const h = c.init!.headers as Record<string, string>;
      expect(h.Authorization).toBe("Bearer user-token");
      expect(h.apikey).toBe("anon-key");
      expect(JSON.stringify(c.init)).not.toContain("service-role-must-never-be-used");
      expect(JSON.stringify(c.init)).not.toContain("someone-else");
    }
    const sent = JSON.parse(String(calls[1].init!.body));
    expect(Object.keys(sent)).toEqual(["data"]);
    expect(sent.data.terms_version).toBe(TERMS_VERSION);
    expect(Number.isFinite(Date.parse(sent.data.terms_accepted_at))).toBe(true);
  });
  it("keeps an existing acceptance and does not write again", async () => {
    stub(new Response(JSON.stringify({ id: "u1", user_metadata: { terms_accepted_at: "2026-12-07T01:00:00Z" } }), { status: 200 }));
    const res = await post({ termsAccepted: true });
    expect(res.status).toBe(200);
    expect((await res.json()).alreadyAccepted).toBe(true);
    expect(calls).toHaveLength(1);
  });
  it("an invalid token is a 401 and nothing is written", async () => {
    stub(new Response("{}", { status: 401 }));
    expect((await post({ termsAccepted: true })).status).toBe(401);
    expect(calls).toHaveLength(1);
  });
  it("an upstream failure on write is a 502, not a success", async () => {
    stub(new Response(JSON.stringify({ id: "u1", user_metadata: {} }), { status: 200 }), new Response("{}", { status: 500 }));
    expect((await post({ termsAccepted: true })).status).toBe(502);
  });
  it("caps the body size", async () => {
    stub(new Response("{}"));
    expect((await post({ termsAccepted: true, pad: "x".repeat(2000) })).status).toBe(413);
  });
});
