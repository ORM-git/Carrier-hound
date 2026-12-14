import { describe, expect, it } from "vitest";
import { classifyFreeServiceStatus, fetchFreeLogoDetailed, fetchFreeLogoService } from "../logoResolver";
import { makePng } from "./pngFixture";

const PNG = makePng(64, 64, "acme");

const respond = (status: number, body?: Buffer) =>
  new Response(body ? new Uint8Array(body) : null, {
    status,
    headers: body ? { "content-type": "image/png" } : {},
  });

/**
 * A tier that refused to answer is not a tier that answered "no icon" (13 Dec 2026).
 *
 * Eleven of sixteen probes were rate-limited by the free logo service during a burst, and the resolver recorded
 * every one of them as "no logo" - which made the repair run's own conversion rate partly a measurement of its own
 * rate limiting, and would have shown as an unexplained ceiling in every dry run since.
 */
describe("classifyFreeServiceStatus", () => {
  it("treats 404 and 410 as an answer", () => {
    expect(classifyFreeServiceStatus(404)).toBe("not-found");
    expect(classifyFreeServiceStatus(410)).toBe("not-found");
  });

  it("treats a rate limit, an auth refusal, a server error and a dead connection as refusals", () => {
    for (const st of [429, 401, 403, 500, 502, 503, null]) {
      expect(classifyFreeServiceStatus(st)).toBe("could-not-ask");
    }
  });

  it("treats a 200 that failed validation as an answer, because the service did respond", () => {
    expect(classifyFreeServiceStatus(200)).toBe("not-found");
  });
});

describe("fetchFreeLogoDetailed", () => {
  it("reports found with the service that answered", async () => {
    const out = await fetchFreeLogoDetailed("acme.com", 32, async () => respond(200, PNG));
    expect(out.result).toBe("found");
    if (out.result === "found") expect(out.logo.serviceName).toBe("unavatar");
  });

  it("reports not-found when every tier answers that there is nothing", async () => {
    const out = await fetchFreeLogoDetailed("acme.com", 32, async () => respond(404));
    expect(out).toEqual({ result: "not-found", domain: "acme.com" });
  });

  it("reports could-not-ask, with the status, when a tier rate-limits us", async () => {
    const out = await fetchFreeLogoDetailed("acme.com", 32, async () => respond(429));
    expect(out).toMatchObject({ result: "could-not-ask", domain: "acme.com", status: 429 });
  });

  it("reports could-not-ask when the connection dies rather than calling it a miss", async () => {
    const out = await fetchFreeLogoDetailed("acme.com", 32, async () => {
      throw new Error("ECONNRESET");
    });
    expect(out.result).toBe("could-not-ask");
  });

  it("keeps the null-or-logo signature unchanged for existing callers", async () => {
    expect(await fetchFreeLogoService("acme.com", 32, async () => respond(429))).toBeNull();
    const found = await fetchFreeLogoService("acme.com", 32, async () => respond(200, PNG));
    expect(found?.serviceName).toBe("unavatar");
  });

  it("asks each tier once: classifying a miss must not double the load on a tier that is throttling us", async () => {
    let calls = 0;
    await fetchFreeLogoDetailed("acme.com", 32, async () => {
      calls++;
      return respond(404);
    });
    expect(calls).toBe(3);
  });
});
