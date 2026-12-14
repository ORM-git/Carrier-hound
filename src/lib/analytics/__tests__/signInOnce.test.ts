// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { __resetSignInOnceForTests, claimNewSignup, claimSignIn, isFirstSignIn } from "../signInOnce";

const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

beforeEach(() => {
  localStorage.clear();
  __resetSignInOnceForTests();
});

describe("isFirstSignIn", () => {
  it("is true when last_sign_in_at equals created_at, or the confirmation time", () => {
    const t = iso(1000);
    expect(isFirstSignIn({ id: "a", created_at: t, last_sign_in_at: t })).toBe(true);
    expect(isFirstSignIn({ id: "a", created_at: iso(3_600_000), email_confirmed_at: t, last_sign_in_at: t })).toBe(true);
  });
  it("is false for a later login on an older account", () => {
    expect(isFirstSignIn({ id: "a", created_at: iso(300_000), last_sign_in_at: iso(1000) })).toBe(false);
    expect(isFirstSignIn({ id: "a", created_at: iso(86_400_000) })).toBe(false);
  });
  it("is true for a brand-new account however the provider reports the sign-in", () => {
    // A Google signup can arrive with no last_sign_in_at at all: created_at is then the only new-account signal.
    expect(isFirstSignIn({ id: "a", created_at: iso(1000) })).toBe(true);
    expect(isFirstSignIn({ id: "a", created_at: iso(1000), last_sign_in_at: null })).toBe(true);
  });
});

describe("claimSignIn", () => {
  const t = iso(1000);
  it("claims a new account's first sign-in once as signup", () => {
    const u = { id: "n1", created_at: t, last_sign_in_at: t };
    expect(claimSignIn("x", u)).toBe("signup");
    expect(claimSignIn("x", u)).toBeNull();
    expect(claimSignIn("x", u)).toBeNull();
  });
  it("a returning user is a login, once per sign-in", () => {
    const u = { id: "o1", created_at: iso(86_400_000 * 9), last_sign_in_at: iso(5000) };
    expect(claimSignIn("x", u)).toBe("login");
    expect(claimSignIn("x", u)).toBeNull();
    expect(claimSignIn("x", { ...u, last_sign_in_at: new Date().toISOString() })).toBe("login");
  });
  it("a brand-new account is claimed as a signup even when the provider sent no last_sign_in_at", () => {
    const oauth = { id: "g1", created_at: iso(1000), last_sign_in_at: null };
    expect(claimSignIn("posthog", oauth)).toBe("signup");
  });
  it("sinks are independent and a missing user claims nothing", () => {
    const u = { id: "n2", created_at: t, last_sign_in_at: t };
    expect(claimSignIn("a", u)).toBe("signup");
    expect(claimSignIn("b", u)).toBe("signup");
    expect(claimSignIn("a", null)).toBeNull();
    expect(claimSignIn("a", {})).toBeNull();
  });
});

describe("claimNewSignup", () => {
  it("claims a brand-new account once, and never as a login", () => {
    const fresh = { id: "n3", created_at: iso(1000), last_sign_in_at: null };
    expect(claimNewSignup("posthog", fresh)).toBe("signup");
    expect(claimNewSignup("posthog", fresh)).toBeNull();
    const old = { id: "o3", created_at: iso(86_400_000), last_sign_in_at: iso(1000) };
    expect(claimNewSignup("posthog", old)).toBeNull();
    expect(claimNewSignup("posthog", null)).toBeNull();
  });

  it("does not repeat a signup the sign-in itself already recorded", () => {
    const fresh = { id: "n4", created_at: iso(1000), last_sign_in_at: iso(1000) };
    expect(claimSignIn("posthog", fresh)).toBe("signup");
    expect(claimNewSignup("posthog", fresh)).toBeNull();
  });
});
