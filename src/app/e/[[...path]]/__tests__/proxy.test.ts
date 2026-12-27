import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The three requirements PostHog's proxy reference says fail silently, plus the one this change must not break:
 * the consent gate. A proxy that looks deployed and captures nothing is worse than no proxy, because the site looks
 * fine and the data is gone.
 */
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const importRoute = async () => import("../route");

function captureUpstream() {
  fetchMock.mockResolvedValue(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
  return () => {
    const [url, init] = fetchMock.mock.calls[0];
    return { url: String(url), headers: new Headers((init as RequestInit).headers) };
  };
}

describe("PostHog proxy on /e/*", () => {
  it("sets Host to the PostHog host, which is what stops the 401", async () => {
    const { POST } = await importRoute();
    const upstream = captureUpstream();
    await POST(new Request("https://careermonke.com/e/?ip=1", { method: "POST", body: "{}" }));
    const { url, headers } = upstream();
    expect(url.startsWith("https://us.i.posthog.com/")).toBe(true);
    expect(headers.get("Host"), "a missing Host header is a 401 with no other symptom").toBe("us.i.posthog.com");
  });

  it("routes /static and /array to the asset host and everything else to ingestion", async () => {
    const { GET } = await importRoute();
    captureUpstream();
    await GET(new Request("https://careermonke.com/e/static/array.js"));
    await GET(new Request("https://careermonke.com/e/i/v1/decide"));
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls[0].startsWith("https://us-assets.i.posthog.com/"), `asset: ${urls[0]}`).toBe(true);
    expect(urls[1].startsWith("https://us.i.posthog.com/"), `ingest: ${urls[1]}`).toBe(true);
  });

  it("forwards PostHog-* headers and Content-Encoding unchanged", async () => {
    const { POST } = await importRoute();
    const upstream = captureUpstream();
    await POST(
      new Request("https://careermonke.com/e/?ip=1", {
        method: "POST",
        body: "{}",
        headers: {
          "PostHog-Sdk-Info": "posthog-js/1.0",
          "PostHog-Attempt": "1",
          "Content-Encoding": "gzip",
          "Content-Type": "application/json",
        },
      })
    );
    const { headers } = upstream();
    expect(headers.get("PostHog-Sdk-Info")).toBe("posthog-js/1.0");
    expect(headers.get("PostHog-Attempt")).toBe("1");
    expect(headers.get("Content-Encoding"), "a decoded body with a live Content-Encoding header corrupts capture").toBe("gzip");
  });

  it("returns the upstream status and Retry-After unchanged", async () => {
    const { POST } = await importRoute();
    fetchMock.mockResolvedValue(
      new Response("{}", { status: 429, headers: { "Retry-After": "7", "Content-Type": "application/json" } })
    );
    const response = await POST(new Request("https://careermonke.com/e/?ip=1", { method: "POST", body: "{}" }));
    expect(response.status, "capture v1 reads the status; a rewritten 200 hides a rate limit").toBe(429);
    expect(response.headers.get("Retry-After")).toBe("7");
  });

  it("keeps our own session token out of the request and forwards only PostHog keys", async () => {
    const { POST } = await importRoute();
    const upstream = captureUpstream();
    await POST(
      new Request("https://careermonke.com/e/?ip=1", {
        method: "POST",
        body: "{}",
        headers: { Authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.oursessiontoken", Cookie: "cm_session=secret" },
      })
    );
    const { headers } = upstream();
    expect(headers.get("Authorization"), "our session token must never reach a third party").toBeNull();
    expect(headers.get("Cookie")).toBeNull();

    fetchMock.mockClear();
    await POST(
      new Request("https://careermonke.com/e/?ip=1", {
        method: "POST",
        body: "{}",
        headers: { Authorization: "Bearer phc_projecttoken" },
      })
    );
    expect(upstream().headers.get("Authorization")).toBe("Bearer phc_projecttoken");
  });
});
