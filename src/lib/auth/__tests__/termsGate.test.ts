import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { needsTermsAcceptance, TERMS_ACK_STORAGE_KEY, TERMS_REQUIRED_FROM, TERMS_VERSION } from "@/lib/auth/terms";
import { acceptTermsUrl, termsGateDestination } from "@/lib/auth/termsGate";

const NEW = "2026-12-07T03:00:00Z";
const OLD = "2026-11-01T00:00:00Z";

describe("needsTermsAcceptance: new vs returning", () => {
  it("cutover is 2026-12-06T00:00:00Z", () => {
    expect(TERMS_REQUIRED_FROM).toBe("2026-12-06T00:00:00Z");
  });
  it("account created after the cutover with no acceptance needs it", () => {
    expect(needsTermsAcceptance({ created_at: NEW, user_metadata: {} })).toBe(true);
    expect(needsTermsAcceptance({ created_at: NEW, user_metadata: null })).toBe(true);
    expect(needsTermsAcceptance({ created_at: "2026-12-06T00:00:00Z" })).toBe(true);
  });
  it("a returning account (before the cutover) is never asked, with or without metadata", () => {
    expect(needsTermsAcceptance({ created_at: OLD, user_metadata: {} })).toBe(false);
    expect(needsTermsAcceptance({ created_at: "2026-12-05T23:59:59Z" })).toBe(false);
  });
  it("a new account that already accepted is not asked", () => {
    expect(needsTermsAcceptance({ created_at: NEW, user_metadata: { terms_accepted_at: "2026-12-07T03:00:05Z" } })).toBe(false);
  });
  it("an account we cannot date is never newly blocked", () => {
    expect(needsTermsAcceptance({ created_at: undefined })).toBe(false);
    expect(needsTermsAcceptance({ created_at: "nonsense" })).toBe(false);
    expect(needsTermsAcceptance(null)).toBe(false);
  });
});

describe("termsGateDestination", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const sb = (user: any, token = "tok") => ({ auth: { getSession: async () => ({ data: { session: user ? { access_token: token, user } : null } }) } });
  const newUser = { created_at: NEW, user_metadata: {} };

  it("returning user: continue (null), no network call", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect(await termsGateDestination(sb({ created_at: OLD, user_metadata: {} }), "/jobs")).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
  it("new user without the signup acknowledgement goes to the accept page with returnTo kept", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect(await termsGateDestination(sb(newUser), "/jobs?x=1")).toBe(acceptTermsUrl("/jobs?x=1"));
    expect(acceptTermsUrl("/jobs?x=1")).toBe("/auth/accept-terms?returnTo=%2Fjobs%3Fx%3D1");
    expect(f).not.toHaveBeenCalled();
  });
  it("new user who ticked the signup box: acceptance is posted with their own token, then continue", async () => {
    store.set(TERMS_ACK_STORAGE_KEY, TERMS_VERSION);
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", f);
    expect(await termsGateDestination(sb(newUser, "my-token"), "/jobs")).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/accept-terms");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer my-token");
    expect(JSON.parse(String(init.body))).toEqual({ termsAccepted: true });
    expect(store.has(TERMS_ACK_STORAGE_KEY)).toBe(false);
  });
  it("an acknowledgement for an older terms version does not count", async () => {
    store.set(TERMS_ACK_STORAGE_KEY, "2020-01-01");
    vi.stubGlobal("fetch", vi.fn());
    expect(await termsGateDestination(sb(newUser), "/jobs")).toBe(acceptTermsUrl("/jobs"));
  });
  it("if saving the acknowledgement fails, fall back to the accept page", async () => {
    store.set(TERMS_ACK_STORAGE_KEY, TERMS_VERSION);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 502 })));
    expect(await termsGateDestination(sb(newUser), "/jobs")).toBe(acceptTermsUrl("/jobs"));
  });
  it("no session or a thrown read: continue, never a lockout", async () => {
    expect(await termsGateDestination(sb(null), "/jobs")).toBeNull();
    expect(await termsGateDestination({ auth: { getSession: async () => { throw new Error("x"); } } }, "/jobs")).toBeNull();
    expect(await termsGateDestination(undefined, "/jobs")).toBeNull();
  });
});
