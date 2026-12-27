import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { ADMIN_EMAIL, ADMIN_EMAIL_LIST } from "@/lib/admin/allowList.server";
import path from "node:path";

/**
 * The admin allow-list holds a real person's address. It may only ever be read by server code: on 2026-12-10
 * the address was shipping inside the client bundle on /admin because a "use client" layout imported it.
 *
 * `server-only` would be the nicer guard, but it throws under the plain-Node scripts this repo runs
 * (scripts/test-admin-*.ts), so the boundary is enforced here instead: walk every client entry point's import
 * graph and fail if any path reaches the allow-list module.
 */

const SRC = path.resolve(__dirname, "../../..");
const ALLOW_LIST = path.resolve(SRC, "lib/admin/allowList.server.ts");
const CONSTANTS = path.resolve(SRC, "lib/admin/constants.ts");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function importsOf(file: string): string[] {
  const source = fs
    .readFileSync(file, "utf8")
    .replace(/^\s*import\s+type\s[\s\S]*?;$/gm, "");
  const specs: string[] = [];
  const patterns = [
    /\bfrom\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /^\s*import\s+["']([^"']+)["']\s*;?$/gm,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(source))) specs.push(m[1]);
  }
  return specs;
}

function resolveSpecifier(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.resolve(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function isClientEntry(file: string): boolean {
  const head = fs.readFileSync(file, "utf8").slice(0, 400);
  return /^\s*(?:"use client"|'use client')/.test(head);
}

describe("admin allow-list never reaches client code", () => {
  const files = walk(SRC);
  const clientFiles = files.filter(isClientEntry);

  it("finds the client entry points it is meant to guard", () => {
    expect(clientFiles.length).toBeGreaterThan(20);
  });

  it("no client component's import graph reaches allowList.server", () => {
    const offenders: string[] = [];
    for (const entry of clientFiles) {
      const seen = new Set<string>();
      const queue = [entry];
      while (queue.length) {
        const file = queue.shift()!;
        if (seen.has(file)) continue;
        seen.add(file);
        if (path.resolve(file) === ALLOW_LIST) {
          offenders.push(path.relative(SRC, entry));
          break;
        }
        for (const spec of importsOf(file)) {
          const resolved = resolveSpecifier(file, spec);
          if (resolved && !seen.has(resolved)) queue.push(resolved);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no source file outside the allow-list module carries an admin address as a literal", () => {
    // Importing is not the only way an address leaks: a hardcoded comparison in a client component ships it
    // just as surely (src/app/admin/users/page.tsx did exactly that until this test existed).
    const addresses = [ADMIN_EMAIL, ...ADMIN_EMAIL_LIST]
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean);
    const offenders: string[] = [];
    for (const file of files) {
      if (path.resolve(file) === ALLOW_LIST) continue;
      const source = fs.readFileSync(file, "utf8").toLowerCase();
      for (const address of addresses) {
        if (source.includes(address)) offenders.push(`${path.relative(SRC, file)} contains ${address}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("constants.ts holds no admin address and re-exports nothing from the allow-list", () => {
    const source = fs.readFileSync(CONSTANTS, "utf8");
    expect(source).not.toMatch(/xbsuryakant/i);
    // A comment may name the module; an import or a re-export may not.
    expect(source).not.toMatch(/from\s+["'][^"']*allowList\.server["']/);
    expect(source).not.toMatch(/export\s+(?:\*|\{[^}]*\})\s*from\s+["'][^"']*allowList\.server["']/);
  });

  it("the allow-list is imported by server code only", () => {
    const importers = files.filter((f) => importsOf(f).some((s) => resolveSpecifier(f, s) === ALLOW_LIST));
    const relative = importers.map((f) => path.relative(SRC, f)).sort();
    expect(relative).toEqual([
      "lib/admin/analytics.ts",
      "lib/admin/auth.ts",
      "lib/auth/approval.ts",
      "middleware.ts",
    ]);
  });
});
