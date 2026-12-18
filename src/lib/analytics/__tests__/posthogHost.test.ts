import { afterEach, describe, expect, it, vi } from "vitest";

const load = async () => {
  vi.resetModules();
  return import("@/lib/analytics/posthog");
};

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
});

describe("getPostHogHost", () => {
  it("returns the same-origin proxy path in a deployed build", async () => {
    process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com";
    vi.stubGlobal("window", { location: { hostname: "careermonke.com", origin: "https://careermonke.com" } });
    const { getPostHogHost } = await load();
    // The variable is set in production and must NOT win: a fallback would never apply and the proxy would sit unused.
    expect(getPostHogHost()).toBe("https://careermonke.com/e");
  });

  it("keeps the configured host on localhost, where there is no /e route", async () => {
    process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com";
    vi.stubGlobal("window", { location: { hostname: "localhost", origin: "http://localhost:3000" } });
    const { getPostHogHost } = await load();
    expect(getPostHogHost()).toBe("https://us.i.posthog.com");
  });

  it("keeps the configured host on 127.0.0.1", async () => {
    process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com";
    vi.stubGlobal("window", { location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:3000" } });
    const { getPostHogHost } = await load();
    expect(getPostHogHost()).toBe("https://us.i.posthog.com");
  });

  it("falls back to the PostHog host when nothing is configured and there is no window", async () => {
    const { getPostHogHost } = await load();
    expect(getPostHogHost()).toBe("https://us.i.posthog.com");
  });
});
