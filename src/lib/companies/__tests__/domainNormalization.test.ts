import { describe, expect, it } from "vitest";
import { normalizeEmployerDomain, registrableDomain, isPlatformHost, toHost } from "../domainNormalization";

describe("employer domain normalization", () => {
  it("keeps a plain domain as it is", () => {
    expect(normalizeEmployerDomain("corti.ai")).toEqual({ domain: "corti.ai", input: "corti.ai", normalized: false });
  });

  it("strips the scheme, a path and a leading www", () => {
    expect(normalizeEmployerDomain("https://www.acme.com/careers?x=1")?.domain).toBe("acme.com");
    expect(toHost("HTTP://WWW.Acme.COM:443/jobs")).toBe("acme.com");
  });

  it("reduces a subdomain of the right company to the registrable domain", () => {
    expect(normalizeEmployerDomain("careers.polarsteps.com")).toEqual({
      domain: "polarsteps.com",
      input: "careers.polarsteps.com",
      normalized: true,
    });
    expect(normalizeEmployerDomain("blog.kraken.com")?.domain).toBe("kraken.com");
    expect(normalizeEmployerDomain("jobs.kiwi.com")?.domain).toBe("kiwi.com");
  });

  it("rejects a platform host rather than storing it as the employer", () => {
    expect(normalizeEmployerDomain("temporalio.notion.site")).toBeNull();
    expect(normalizeEmployerDomain("acme.webflow.io")).toBeNull();
    expect(normalizeEmployerDomain("acme.myshopify.com")).toBeNull();
    expect(isPlatformHost("temporalio.notion.site")).toBe(true);
  });

  it("keeps a three-label registrable domain intact", () => {
    expect(registrableDomain("careers.acme.co.uk")).toBe("acme.co.uk");
    expect(normalizeEmployerDomain("careers.acme.co.uk")?.domain).toBe("acme.co.uk");
    expect(normalizeEmployerDomain("acme.co.in")?.domain).toBe("acme.co.in");
  });

  it("refuses junk", () => {
    expect(normalizeEmployerDomain("")).toBeNull();
    expect(normalizeEmployerDomain(null)).toBeNull();
    expect(normalizeEmployerDomain("not a domain")).toBeNull();
    expect(normalizeEmployerDomain("localhost")).toBeNull();
    expect(normalizeEmployerDomain("co.uk")).toBeNull();
  });
});
