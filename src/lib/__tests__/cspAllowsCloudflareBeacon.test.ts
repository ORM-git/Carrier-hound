// The Cloudflare Web Analytics beacon is injected into our HTML at the edge (automatic setup), and our own CSP was
// blocking it: `static.cloudflareinsights.com` was absent from script-src, so every page that carried the beacon
// recorded a ScriptLoadError in PostHog - 987 occurrences across 112 users in seven days, which was most of the error
// volume and hid the real errors underneath (28 Dec 2026).
//
// The script host was not enough, and the assumption that it would be was wrong on this deployment (28 Dec 2026). The
// beacon posts CROSS-ORIGIN to https://cloudflareinsights.com/cdn-cgi/rum, not to the zone's own /cdn-cgi/rum, so
// `connect-src 'self'` did not cover it: the script loaded and its POST was blocked. Measured three ways on the fixed
// build - a listener on cdn-cgi/rum got no response in 25 s, a control fetch succeeded for us.i.posthog.com and failed
// with "Failed to fetch" for cloudflareinsights.com, and the RUM performance entry had duration 0 and size 0.
//
// So the transmission host is a second entry, and the lesson is in the cell below: a beacon that is blocked and a
// beacon that is silent both produce no errors, so the absence of an error is not evidence the beacon reports.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const headers = readFileSync(resolve(__dirname, "../../../public/_headers"), "utf8");
const csp = /^\s*Content-Security-Policy:\s*(.+)$/m.exec(headers)?.[1] ?? "";
const directive = (name: string) =>
  (csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "").slice(name.length).trim();

describe("our CSP lets the Cloudflare beacon load", () => {
  it("script-src allows the beacon's host", () => {
    expect(csp, "no CSP in public/_headers").toBeTruthy();
    expect(directive("script-src"), "the beacon host is not allowed, so every injected beacon is blocked by us").toContain(
      "https://static.cloudflareinsights.com"
    );
  });

  it("connect-src allows the host the beacon actually posts to", () => {
    // Not /cdn-cgi/rum on our own origin: the beacon posts cross-origin to cloudflareinsights.com. Without this the
    // script loads, its POST is blocked, and nothing says so - no exception, no failed resource, no data.
    expect(directive("connect-src")).toContain("https://cloudflareinsights.com");
    // 'self' stays for everything that does post to us.
    expect(directive("connect-src")).toContain("'self'");
  });

  it("nothing else in the CSP was widened", () => {
    // The card adds one host to one directive. The other directives are asserted so a later edit cannot ride along.
    expect(directive("object-src")).toBe("'none'");
    expect(directive("base-uri")).toBe("'self'");
    expect(directive("frame-ancestors")).toBe("'none'");
    expect(directive("default-src")).toBe("'self'");
    expect(directive("script-src")).not.toContain("*");
  });
});
