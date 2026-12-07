import { afterEach, describe, expect, it } from "vitest";
import { isPreviewHost, loadTestBypass, readLoadTestToken, timingSafeEqualStrings } from "../loadTestBypass";

const TOKEN = "t".repeat(40);
const CTX = Symbol.for("__cloudflare-request-context__");
const req = (host: string, header?: string) =>
  new Request(`https://${host}/api/stats`, { headers: header === undefined ? {} : { "x-loadtest-token": header } });

afterEach(() => {
  delete (globalThis as any)[CTX];
  delete process.env.LOADTEST_BYPASS_TOKEN;
});

describe("loadTestBypass", () => {
  it("honors a matching token on a preview host", () => {
    expect(loadTestBypass(req("abc123.carrier-hound.pages.dev", TOKEN), TOKEN)).toBe(true);
    expect(loadTestBypass(req("feature-x.carrier-hound.pages.dev", TOKEN), TOKEN)).toBe(true);
  });
  it("never honors on production hosts, even with the right token", () => {
    for (const h of ["careermonke.com", "www.careermonke.com", "carrier-hound.pages.dev", "CAREERMONKE.COM:443"]) {
      expect(loadTestBypass(req(h, TOKEN), TOKEN)).toBe(false);
    }
  });
  it("a trailing-dot host cannot turn a production host into a preview host, and a preview host with a dot still works", () => {
    for (const h of ["careermonke.com.", "www.careermonke.com.", "carrier-hound.pages.dev.", "carrier-hound.pages.dev.."]) {
      expect(isPreviewHost(h)).toBe(false);
      expect(loadTestBypass(req(h, TOKEN), TOKEN)).toBe(false);
    }
    expect(isPreviewHost("abc.carrier-hound.pages.dev.")).toBe(true);
  });
  it("rejects lookalike hosts", () => {
    for (const h of ["carrier-hound.pages.dev.evil.com", "evilcarrier-hound.pages.dev", "x.pages.dev", ".carrier-hound.pages.dev"]) {
      expect(isPreviewHost(h)).toBe(false);
    }
  });
  it("rejects missing, wrong or different-length tokens", () => {
    const h = "abc.carrier-hound.pages.dev";
    expect(loadTestBypass(req(h), TOKEN)).toBe(false);
    expect(loadTestBypass(req(h, "x".repeat(40)), TOKEN)).toBe(false);
    expect(loadTestBypass(req(h, TOKEN + "x"), TOKEN)).toBe(false);
    expect(loadTestBypass(req(h, TOKEN.slice(0, -1)), TOKEN)).toBe(false);
  });
  it("is off when the token is unset or short", () => {
    const h = "abc.carrier-hound.pages.dev";
    expect(loadTestBypass(req(h, "short"), "short")).toBe(false);
    expect(loadTestBypass(req(h, ""), "")).toBe(false);
    expect(loadTestBypass(req(h, TOKEN))).toBe(false); // no token in any env
  });
  it("fails closed on a bad request object", () => {
    expect(loadTestBypass(null, TOKEN)).toBe(false);
    expect(loadTestBypass(undefined, TOKEN)).toBe(false);
  });
  it("compare is exact", () => {
    expect(timingSafeEqualStrings("abc", "abc")).toBe(true);
    expect(timingSafeEqualStrings("abc", "abd")).toBe(false);
    expect(timingSafeEqualStrings("abc", "abcd")).toBe(false);
  });
  it("reads the token from the Cloudflare request-context global, then process.env", () => {
    const h = "abc.carrier-hound.pages.dev";
    expect(readLoadTestToken()).toBe("");
    (globalThis as any)[CTX] = { env: { LOADTEST_BYPASS_TOKEN: TOKEN } };
    expect(readLoadTestToken()).toBe(TOKEN);
    expect(loadTestBypass(req(h, TOKEN))).toBe(true);
    delete (globalThis as any)[CTX];
    process.env.LOADTEST_BYPASS_TOKEN = TOKEN;
    expect(readLoadTestToken()).toBe(TOKEN);
    expect(loadTestBypass(req(h, TOKEN))).toBe(true);
  });
  it("a throwing or odd context global falls back safely", () => {
    Object.defineProperty(globalThis, CTX, { configurable: true, get() { throw new Error("boom"); } });
    expect(readLoadTestToken()).toBe("");
    delete (globalThis as any)[CTX];
    (globalThis as any)[CTX] = { env: { LOADTEST_BYPASS_TOKEN: 12345 } };
    expect(readLoadTestToken()).toBe("");
  });
});
