// @vitest-environment jsdom
// The returnTo a reader signed in for used to die at /start's hardcoded "/demo" push, so a reader who then left the
// demo by its own exit landed on a generic feed. It is carried into the demo and consumed only where the demo hands the
// reader on: the demo's own masked-feed ending is untouched, which the middle cell pins byte for byte.
import { beforeEach, describe, expect, it } from "vitest";
import { DEMO_RETURN_KEY, carriedDemoReturn, demoPricingHref, demoReturnHref, rememberDemoReturn } from "@/lib/demo/demoFunnel";

beforeEach(() => { window.sessionStorage.clear(); });

describe("the return a reader signed in for, carried into the demo", () => {
  it("is where the demo hands them on when they leave it by its own exit", () => {
    rememberDemoReturn("/profile");
    expect(carriedDemoReturn()).toBe("/profile");
    expect(demoPricingHref("engineering")).toBe(
      `/pricing?next=${encodeURIComponent("/profile")}&demo=1`
    );
  });

  it("leaves the demo's own ending exactly as it was when nothing was carried", () => {
    expect(demoPricingHref("engineering")).toBe(
      `/pricing?next=${encodeURIComponent(demoReturnHref("engineering"))}&demo=1`
    );
  });

  it("refuses a destination that is not a same-site path, on the way out as well as the way in", () => {
    for (const bad of ["//evil.example", "https://evil.example/x", "/a\\b", ""]) {
      rememberDemoReturn(bad);
      expect(carriedDemoReturn(), bad).toBeNull();
      expect(demoPricingHref("engineering"), bad).toBe(
        `/pricing?next=${encodeURIComponent(demoReturnHref("engineering"))}&demo=1`
      );
    }
    // And a value that got into storage by another route is refused at the point it would be navigated to.
    window.sessionStorage.setItem(DEMO_RETURN_KEY, "//evil.example");
    expect(carriedDemoReturn()).toBeNull();
  });
});
