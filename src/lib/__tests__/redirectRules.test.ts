import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Guard for public/_redirects: a rule whose target can match its own source loops forever.
 *
 * 12 Dec, production: `/jobs/* /jobs/detail 200` matched /jobs/detail itself, so the rewrite target was the
 * path being rewritten and every reader who opened a job card got ERR_TOO_MANY_REDIRECTS. A reviewer reading
 * the file sees a sensible rule; only a test that asks "can this rule match its own target?" sees the loop.
 */

interface Rule {
  source: string;
  target: string;
  status: string;
  line: number;
}

function rules(): Rule[] {
  const text = readFileSync("public/_redirects", "utf8");
  const out: Rule[] = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const parts = line.split(/\s+/);
    if (parts.length < 2) return;
    out.push({ source: parts[0], target: parts[1], status: parts[2] || "301", line: i + 1 });
  });
  return out;
}

/** Does a `_redirects` source pattern match this concrete path? Splat and :placeholder both match here. */
function sourceMatches(source: string, path: string): boolean {
  const escaped = source
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/:[A-Za-z_][A-Za-z0-9_]*/g, "[^/]+");
  return new RegExp(`^${escaped}$`).test(path);
}

describe("public/_redirects", () => {
  it("has no rule whose own target is a path that rule would match again", () => {
    // A 404 rule serves the not-found page; it does not re-enter routing, so it cannot loop.
    const loops = rules()
      .filter((r) => !r.status.startsWith("404"))
      .filter((r) => sourceMatches(r.source, r.target.split("?")[0]))
      .map((r) => `line ${r.line}: ${r.source} -> ${r.target} (${r.status}) matches its own target`);
    expect(loops).toEqual([]);
  });

  it("does not rewrite /jobs/detail anywhere: that route is the target, not a source", () => {
    const offenders = rules()
      .filter((r) => r.source !== "/jobs/detail" && sourceMatches(r.source, "/jobs/detail"))
      .filter((r) => r.target.split("?")[0] === "/jobs/detail")
      .map((r) => `line ${r.line}: ${r.source} -> ${r.target}`);
    expect(offenders).toEqual([]);
  });

  it("still sends the legacy .html aliases to their canonical routes", () => {
    const bySource = new Map(rules().map((r) => [r.source, r]));
    for (const route of ["/admin", "/resume", "/tracker", "/profile", "/radar", "/settings", "/applications", "/onboarding"]) {
      const rule = bySource.get(`${route}.html`);
      expect(rule, `${route}.html`).toBeDefined();
      expect(rule!.target).toBe(route);
    }
  });
});
