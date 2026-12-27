// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const load = async () => {
  vi.resetModules();
  return import("@/lib/analytics/posthog");
};

function at(hostname: string, origin: string, pathname = "/jobs") {
  vi.stubGlobal("window", {
    location: { hostname, origin, pathname },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
}

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
});

describe("getPostHogHost", () => {
  it("returns the same-origin proxy path in a deployed build", async () => {
    process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com";
    at("careermonke.com", "https://careermonke.com");
    const { getPostHogHost } = await load();
    // The variable is set in production and must NOT win: a fallback would never apply and the proxy would sit unused.
    expect(getPostHogHost()).toBe("https://careermonke.com/e");
  });

  // Every host in the guard, so no branch of the list is trusted without being exercised.
  it.each([
    ["localhost", "http://localhost:3000"],
    ["127.0.0.1", "http://127.0.0.1:3000"],
    ["[::1]", "http://[::1]:3000"],
    ["macbook.local", "http://macbook.local:3000"],
  ])("keeps the configured host on %s", async (hostname, origin) => {
    process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com";
    at(hostname, origin);
    const { getPostHogHost } = await load();
    expect(getPostHogHost()).toBe("https://us.i.posthog.com");
  });

  it("falls back to the PostHog host when nothing is configured and there is no window", async () => {
    const { getPostHogHost } = await load();
    expect(getPostHogHost()).toBe("https://us.i.posthog.com");
  });
});

describe("warnIfHostIsNotThisOrigin", () => {
  it("fires when the resolved host is not this origin", async () => {
    at("careermonke.com", "https://careermonke.com");
    const { warnIfHostIsNotThisOrigin } = await load();
    expect(warnIfHostIsNotThisOrigin("https://us.i.posthog.com")).toBe(true);
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the host is our own proxy path", async () => {
    at("careermonke.com", "https://careermonke.com");
    const { warnIfHostIsNotThisOrigin } = await load();
    expect(warnIfHostIsNotThisOrigin("https://careermonke.com/e")).toBe(false);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("stays quiet on localhost, where the direct host is the correct value", async () => {
    at("localhost", "http://localhost:3000");
    const { warnIfHostIsNotThisOrigin } = await load();
    expect(warnIfHostIsNotThisOrigin("https://us.i.posthog.com")).toBe(false);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("warns only once", async () => {
    at("careermonke.com", "https://careermonke.com");
    const { warnIfHostIsNotThisOrigin } = await load();
    warnIfHostIsNotThisOrigin("https://us.i.posthog.com");
    warnIfHostIsNotThisOrigin("https://typo.example.com");
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});
