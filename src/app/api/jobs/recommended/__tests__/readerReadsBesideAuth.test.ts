import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { unverifiedSubject } from "@/lib/auth/unverifiedSubject";

/**
 * The reader's own reads start beside the token's verification, not after it (22 Dec). What must hold:
 * the saving is real (they are issued while getUser is still open), and the guess never becomes an identity
 * (a token that does not verify, or verifies as someone else, is never answered with the claimed user's data).
 */
const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

const state = vi.hoisted(() => ({
  events: [] as string[],
  verifiedAs: null as string | null,
}));

const ROWS = Array.from({ length: 6 }, (_, i) => ({
  id: `job-${i}`, title: "Software Engineer", company: `Company ${i}`, location: "Bengaluru, India", remote: false,
  country_code: "IN", job_type: "full-time", status: "active", is_active: true, category: "engineering",
  posted_at: new Date(Date.now() - i * 3600_000).toISOString(), first_seen_at: new Date().toISOString(),
}));

vi.mock("@/lib/ai/serviceHandler", async (importOriginal) => {
  const builder = (table: string): any => {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (ok: any, bad: any) => Promise.resolve({ data: table === "jobs" ? ROWS : [], error: null, count: 6 }).then(ok, bad);
        }
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        if (prop === "eq") return (column: string, value: any) => {
          if (table === "user_preferences" && column === "user_id") state.events.push(`prefs:${value}`);
          return b;
        };
        return () => b;
      },
    });
    return b;
  };
  const client = {
    from: (table: string) => builder(table),
    rpc: () => builder("rpc"),
    auth: {
      getUser: async () => {
        await new Promise((r) => setTimeout(r, 30));
        state.events.push("auth:end");
        return { data: { user: state.verifiedAs ? { id: state.verifiedAs } : null }, error: null };
      },
    },
  };
  return { ...(await importOriginal<any>()), getSupabaseAdminClient: () => client };
});

vi.mock("@/lib/billing/serverEntitlement", () => {
  // Alice is Pro, nobody else is: an answer built on the wrong reads shows up as isPro.
  const read = async (id: string) => {
    state.events.push(`plan:${id}`);
    return { isPro: id === "11111111-1111-4111-8111-111111111111", status: "none", planName: "x", inGracePeriod: false };
  };
  return { getServerEntitlement: read, getServerEntitlementOrNull: read };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = (sub: unknown, exp: unknown = Math.floor(Date.now() / 1000) + 3600) => `${enc({ alg: "HS256" })}.${enc({ sub, exp })}.sig`;
const ask = (token: string) =>
  feed(new Request("https://x.test/api/jobs/recommended?pageSize=5", { headers: { authorization: `Bearer ${token}` } }));

let feed: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  feed = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

beforeEach(() => { state.events = []; state.verifiedAs = null; });

describe("the reader's reads run beside the token's verification", () => {
  it("issues them before getUser answers, once, and uses them", async () => {
    state.verifiedAs = ALICE;
    const body = await (await ask(jwt(ALICE))).json();
    expect(state.events.indexOf(`plan:${ALICE}`)).toBeGreaterThanOrEqual(0);
    expect(state.events.indexOf(`plan:${ALICE}`)).toBeLessThan(state.events.indexOf("auth:end"));
    expect(state.events.indexOf(`prefs:${ALICE}`)).toBeLessThan(state.events.indexOf("auth:end"));
    expect(state.events.filter((e) => e === `plan:${ALICE}`)).toHaveLength(1);
    expect(body.isPro).toBe(true);
  });

  it("a token that does not verify is a guest, whatever user it names", async () => {
    const res = await ask(jwt(ALICE));
    expect(res.headers.get("x-cm-viewer")).toBe("guest");
    expect((await res.json()).isPro).toBe(false);
  });

  it("a token that verifies as someone else is answered with that person's reads", async () => {
    state.verifiedAs = BOB;
    const body = await (await ask(jwt(ALICE))).json();
    expect(state.events).toContain(`plan:${BOB}`);
    expect(state.events).toContain(`prefs:${BOB}`);
    expect(body.isPro).toBe(false);
  });

  it("a token with no readable subject verifies first and reads second, as before", async () => {
    state.verifiedAs = ALICE;
    const body = await (await ask("opaque-token")).json();
    expect(state.events.indexOf("auth:end")).toBeLessThan(state.events.indexOf(`plan:${ALICE}`));
    expect(body.isPro).toBe(true);
  });
});

describe("unverifiedSubject", () => {
  it("reads a live UUID subject and nothing else", () => {
    expect(unverifiedSubject(jwt(ALICE))).toBe(ALICE);
    expect(unverifiedSubject(jwt(ALICE, 1))).toBeNull();
    expect(unverifiedSubject(jwt(ALICE, undefined as any).replace(/\.[^.]+\./, `.${enc({ sub: ALICE })}.`))).toBeNull();
    expect(unverifiedSubject(jwt("service_role"))).toBeNull();
    for (const bad of ["", "a.b", "a.b.c", "a.%%%.c"]) expect(unverifiedSubject(bad)).toBeNull();
  });
});
