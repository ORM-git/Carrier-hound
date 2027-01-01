import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * A secret is not in `process.env` on Cloudflare Pages: only variables declared in the build environment are, and a
 * secret is not one of them. A server file that reads a secret from `process.env` alone therefore works locally and
 * reports "cannot read SUPABASE_SERVICE_ROLE_KEY" in production - which is what happened twice: the billing order route
 * (#649) and, since 22 Dec, /api/ticker, 111 Sentry events while the route still answered 200 from its fallback.
 *
 * This check covers the whole server surface rather than the two files that happened to be broken, because the next one
 * will be a file nobody has looked at yet.
 *
 * KNOWN_READS is the honest part. Twenty-one files still read the key this way. They are listed, not hidden: a file on
 * this list that starts using the runtime env is not an error, and a file that is NOT on this list and reads the key
 * from `process.env` alone fails the check. Converting the list is its own card; the point of this one is that the list
 * cannot grow quietly.
 */
const SECRETS = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_KEY"];
const RUNTIME_READERS = [
  "getRuntimeEnv(",
  "getServerEnv(",
  "__cloudflare-request-context__",
  "__cloudflare-env__",
  "getRequestContext(",
];

const KNOWN_READS = new Set<string>([
  "app/api/auth/account-exists/route.ts",
  "app/api/health/route.ts",
  "app/api/jobs/top10/route.ts",
  "app/api/me/quota/route.ts",
  "app/api/radar/jobs/route.ts",
  "app/api/resume/profile/route.ts",
  "app/api/stats/route.ts",
  "lib/account/deleteHandler.ts",
  "lib/account/exportHandler.ts",
  "lib/account/signoutAllHandler.ts",
  "lib/admin/auditLog.ts",
  "lib/admin/auth.ts",
  "lib/api/jobs.ts",
  "lib/api/sharedRateLimit.ts",
  "lib/billing/dunning.ts",
  "lib/billing/quota.ts",
  "lib/flags/flagOverrides.ts",
  "lib/interview-pack/handler.ts",
  "lib/monitoring/errorEvents.ts",
  "lib/skill-what-if/handler.ts",
  "lib/supabase/server.ts",
]);

const ROOT = path.resolve(__dirname, "../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name === ".next") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

function serverFiles(): string[] {
  const files = [...walk(path.join(ROOT, "app/api")), ...walk(path.join(ROOT, "lib"))];
  try {
    if (statSync(path.join(ROOT, "middleware.ts")).isFile()) files.push(path.join(ROOT, "middleware.ts"));
  } catch {}
  return files;
}

function readsSecretFromProcessEnv(source: string): boolean {
  return SECRETS.some((key) =>
    new RegExp(`process\\.env\\.${key}\\b|process\\.env\\[["']${key}["']\\]`).test(source)
  );
}

describe("a secret is read from the request's runtime env, not process.env alone", () => {
  it("no server file outside the known list reads the service role key from process.env only", () => {
    const offenders: string[] = [];
    for (const file of serverFiles()) {
      const source = readFileSync(file, "utf8");
      if (!readsSecretFromProcessEnv(source)) continue;
      if (RUNTIME_READERS.some((reader) => source.includes(reader))) continue;
      const rel = path.relative(ROOT, file);
      if (KNOWN_READS.has(rel)) continue;
      offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it("every file on the known list still exists, so the list cannot outlive the code", () => {
    const missing = [...KNOWN_READS].filter((rel) => {
      try {
        return !statSync(path.join(ROOT, rel)).isFile();
      } catch {
        return true;
      }
    });
    expect(missing).toEqual([]);
  });

  it("the ticker reads the key through the runtime env", () => {
    const source = readFileSync(path.join(ROOT, "app/api/ticker/route.ts"), "utf8");
    expect(source).toContain('getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY"');
    expect(source).not.toMatch(/process\.env\.SUPABASE_SERVICE_ROLE_KEY/);
  });
});
