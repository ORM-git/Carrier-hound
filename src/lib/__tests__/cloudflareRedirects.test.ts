import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Guard for the redirect table Cloudflare actually serves.
 *
 * public/_redirects is NOT that table: scripts/cloudflare-prebuild.mjs backs it up and writes its own
 * CLOUDFLARE_REDIRECTS_CONTENT in its place at build time. So a rule added to public/_redirects has no effect
 * on production, and this is where the rules that do take effect are checked.
 *
 * 12 Dec, production: the table proxied `/jobs/detail /jobs/detail.html 200`. On this host that is a proxy to
 * a path it answers with a 308 back to the clean URL, so /jobs/detail answered 308 to /jobs/detail forever and
 * every job card click landed on ERR_TOO_MANY_REDIRECTS. It survived two rounds of "fixed" reports because the
 * checks curled a build number and a followed redirect instead of the served response.
 */

const SOURCE = readFileSync("scripts/cloudflare-prebuild.mjs", "utf8");

function redirectLines(): string[] {
  const start = SOURCE.indexOf("const CLOUDFLARE_REDIRECTS_CONTENT = [");
  expect(start, "CLOUDFLARE_REDIRECTS_CONTENT must exist in the prebuild script").toBeGreaterThan(-1);
  const end = SOURCE.indexOf("].join(", start);
  expect(end).toBeGreaterThan(start);
  return SOURCE.slice(start, end)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("'") || l.startsWith('"'))
    .map((l) => l.replace(/^['"]|['"],?$/g, ""));
}

describe("the Cloudflare redirect table the build writes", () => {
  it("has no 200 proxy, which on this host is a rewrite the host answers with a redirect", () => {
    const proxying = redirectLines().filter((l) => /\s200!?$/.test(l));
    expect(proxying).toEqual([]);
  });

  it("sends every legacy job URL to the feed with a 301", () => {
    const lines = redirectLines();
    for (const source of ["/jobs/detail", "/jobs/:id", "/jobs/*"]) {
      const rule = lines.find((l) => l.startsWith(`${source} `));
      expect(rule, `${source} rule`).toBeDefined();
      expect(rule!.endsWith(" /jobs 301"), `${source} must 301 to /jobs, got: ${rule}`).toBe(true);
    }
  });

  it("does not rewrite a rule's target in a way the rule itself matches again", () => {
    const lines = redirectLines();
    const loops = lines.filter((l) => {
      const [from, to] = l.split(/\s+/);
      if (!from || !to) return false;
      const pattern = new RegExp(`^${from.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/:[A-Za-z_]\w*/g, "[^/]+")}$`);
      return pattern.test(to);
    });
    expect(loops).toEqual([]);
  });

  it("keeps the two rules that were already working", () => {
    const lines = redirectLines();
    expect(lines).toContain("/job-search /jobs 301");
    expect(lines).toContain("/paywall /jobs 301");
  });
});
