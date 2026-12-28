// The Cloudflare Web Analytics beacon is injected into our HTML at the edge (automatic setup), and our own CSP was
// blocking it: `static.cloudflareinsights.com` was absent from script-src, so every page that carried the beacon
// recorded a ScriptLoadError in PostHog - 987 occurrences across 112 users in seven days, which was most of the error
// volume and hid the real errors underneath (28 Dec 2026).
//
// The script host is the only entry the automatic setup needs: a proxied zone posts its beacon to the site's own
// /cdn-cgi/rum, which `connect-src 'self'` already allows. A manual snippet would post to cloudflareinsights.com and
// would need connect-src too, so if the setup ever changes to a manual token, this cell is where to notice it.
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

  it("the beacon's transmission endpoint is already allowed, because a proxied zone posts to our own origin", () => {
    // Cloudflare's own guidance: automatic setup posts to the site's /cdn-cgi/rum, so 'self' covers it. This cell is the
    // note that a manual snippet would need https://cloudflareinsights.com in connect-src as well.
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
