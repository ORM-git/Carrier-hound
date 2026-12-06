// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { __resetSignInOnceForTests, claimSignIn, isFirstSignIn } from "../signInOnce";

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
  it("is false for a later login, or without last_sign_in_at", () => {
    expect(isFirstSignIn({ id: "a", created_at: iso(300_000), last_sign_in_at: iso(1000) })).toBe(false);
    expect(isFirstSignIn({ id: "a", created_at: iso(1000) })).toBe(false);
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
  it("sinks are independent and a missing user claims nothing", () => {
    const u = { id: "n2", created_at: t, last_sign_in_at: t };
    expect(claimSignIn("a", u)).toBe("signup");
    expect(claimSignIn("b", u)).toBe("signup");
    expect(claimSignIn("a", null)).toBeNull();
    expect(claimSignIn("a", {})).toBeNull();
  });
});
