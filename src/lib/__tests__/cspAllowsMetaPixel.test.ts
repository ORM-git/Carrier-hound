// The Meta pixel is loaded from connect.facebook.net and reports to www.facebook.com. Both hosts
// have to be in our CSP or the failure is silent in the worst way: the script is blocked and no
// event ever fires, or the script loads and every event POST is blocked - which looks exactly like
// a page nobody visited. Same shape as cspAllowsCloudflareBeacon.test.ts, and the same reason:
// a beacon that is blocked and a beacon that is silent both produce no error.
//
// One host per directive, nothing else widened. The other directives are asserted so a later edit
// cannot ride along on this one.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const headers = readFileSync(resolve(__dirname, "../../../public/_headers"), "utf8");
const netlify = readFileSync(resolve(__dirname, "../../../netlify.toml"), "utf8");
const csp = /^\s*Content-Security-Policy:\s*(.+)$/m.exec(headers)?.[1] ?? "";
const directive = (name: string) =>
  (csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "").slice(name.length).trim();

describe("our CSP lets the Meta pixel load and report", () => {
  it("script-src allows the base script's host", () => {
    expect(csp, "no CSP in public/_headers").toBeTruthy();
    expect(directive("script-src"), "connect.facebook.net is missing, so the base script is blocked").toContain(
      "https://connect.facebook.net"
    );
  });

  it("connect-src allows the host events are posted to", () => {
    // The event POST goes to www.facebook.com/tr, cross-origin from us: 'self' does not cover it.
    expect(directive("connect-src")).toContain("https://www.facebook.com");
    expect(directive("connect-src")).toContain("'self'");
  });

  it("img-src allows the pixel's image fallback", () => {
    // fbevents.js falls back to a tracking image when it cannot POST.
    expect(directive("img-src")).toContain("https://www.facebook.com");
  });

  it("nothing else in the CSP was widened", () => {
    expect(directive("object-src")).toBe("'none'");
    expect(directive("base-uri")).toBe("'self'");
    expect(directive("frame-ancestors")).toBe("'none'");
    expect(directive("default-src")).toBe("'self'");
    expect(directive("script-src")).not.toContain("*");
    expect(directive("script-src")).not.toContain("unsafe-eval");
  });

  it("netlify.toml carries the same three hosts, in both policies", () => {
    // public/_headers is what Cloudflare Pages serves; netlify.toml is the other deploy target.
    // A host added to one and not the other is a pixel that works on one deployment and not the
    // other, which is the kind of difference nobody notices until a number looks low.
    const enforced = /Content-Security-Policy\s*=\s*"([^"]+)"/.exec(netlify)?.[1] ?? "";
    const reportOnly = /Content-Security-Policy-Report-Only\s*=\s*"([^"]+)"/.exec(netlify)?.[1] ?? "";
    expect(enforced, "no enforced CSP in netlify.toml").toBeTruthy();
    expect(reportOnly, "no report-only CSP in netlify.toml").toBeTruthy();
    for (const policy of [enforced, reportOnly]) {
      expect(policy).toContain("https://connect.facebook.net");
      expect(policy).toContain("https://www.facebook.com");
    }
  });
});
