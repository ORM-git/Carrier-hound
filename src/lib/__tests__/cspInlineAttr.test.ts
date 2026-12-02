// Audit pass 1: inline event-handler attributes are blocked by the enforced CSP, and nothing in the app relies on them.
// 'unsafe-inline' for <script> elements stays: see docs/security/csp.md section 3.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const headers = readFileSync("public/_headers", "utf8");
const netlify = readFileSync("netlify.toml", "utf8");
const policies = [
  ...Array.from(headers.matchAll(/Content-Security-Policy: (.*)/g), (m) => m[1].trim()),
  ...Array.from(netlify.matchAll(/Content-Security-Policy(?:-Report-Only)? = "([^"]*)"/g), (m) => m[1]),
];
const directive = (csp: string, name: string) =>
  csp.split(";").map((d) => d.trim().split(/\s+/)).find((d) => d[0] === name)?.slice(1);

it("every policy blocks inline handlers and is otherwise the same policy on both hosts", () => {
  expect(policies).toHaveLength(3);
  expect(new Set(policies).size).toBe(1);
  expect(directive(policies[0], "script-src-attr")).toEqual(["'none'"]);
  // Everything the site loads is still allowed (PostHog's bundled chunks are 'self').
  expect(directive(policies[0], "script-src")).toEqual([
    "'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com", "https://checkout.razorpay.com",
    "https://accounts.google.com", "https://apis.google.com",
  ]);
});

it("lets PostHog deliver events to its default host", () => {
  const host = readFileSync("src/lib/analytics/posthog.ts", "utf8").match(/NEXT_PUBLIC_POSTHOG_HOST \|\| "([^"]+)"/)![1];
  expect(directive(policies[0], "connect-src")).toContain(host);
});

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });

it("no source or static HTML uses a handler attribute", () => {
  const handlerAttr = /<[a-z][^<>]*\son[a-z]+\s*=\s*["']|setAttribute\(\s*["']on[a-z]/;
  expect(handlerAttr.test('<img src=x onerror="x()">')).toBe(true); // control
  const files = [...walk("src"), ...walk("public")].filter((f) => /\.(tsx?|html|svg)$/.test(f) && !/\.test\.tsx?$/.test(f));
  expect(files.length).toBeGreaterThan(100);
  expect(files.filter((f) => handlerAttr.test(readFileSync(f, "utf8")))).toEqual([]);
});
