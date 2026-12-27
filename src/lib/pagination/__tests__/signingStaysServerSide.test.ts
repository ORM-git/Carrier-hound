import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// Owner, 15 Dec, via main: signing, verification and key lookup are server-only. The browser treats a server-issued cursor
// as opaque and passes it back; it never mints or verifies one. The keeper found the signing helpers in the /jobs client
// bundle (src/lib/jobs/service.ts is called by the page), which also made the browser's tail mint unsigned cursors and read
// every cursor as "no cursor". This walks the import graph from the client entry points and fails if it ever reaches the
// signing module, so the boundary is a test and not a convention.
const ROOT = path.resolve(__dirname, "../../../..");
const SIGNING = "src/lib/pagination/feedTailCursorSigning.ts";

function resolveImport(from: string, spec: string): string | null {
  let base: string | null = null;
  if (spec.startsWith("@/")) base = path.join(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(path.join(ROOT, from)), spec);
  if (!base) return null;
  for (const c of [base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx"), base]) {
    if (existsSync(c) && /\.(ts|tsx)$/.test(c)) return path.relative(ROOT, c);
  }
  return null;
}

function reaches(entry: string, target: string): string[] | null {
  const seen = new Set<string>();
  const queue: Array<[string, string[]]> = [[entry, [entry]]];
  while (queue.length) {
    const [file, trail] = queue.shift()!;
    if (file === target) return trail;
    if (seen.has(file)) continue;
    seen.add(file);
    const src = readFileSync(path.join(ROOT, file), "utf-8");
    for (const m of src.matchAll(/(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g)) {
      const next = resolveImport(file, m[1]);
      if (next && !seen.has(next)) queue.push([next, [...trail, next]]);
    }
  }
  return null;
}

describe("cursor signing never reaches the browser bundle", () => {
  it("the plain cursor module holds no secret and no crypto", () => {
    const plain = readFileSync(path.join(ROOT, "src/lib/pagination/feedTailCursor.ts"), "utf-8");
    expect(plain).not.toMatch(/crypto\.subtle|SERVICE_ROLE|getRuntimeEnv/);
  });
  for (const entry of ["src/lib/jobs/service.ts", "src/app/jobs/page.tsx"]) {
    it(`${entry} does not import the signing module, directly or through anything it imports`, () => {
      if (!existsSync(path.join(ROOT, entry))) return;
      expect(reaches(entry, SIGNING), `${entry} reaches ${SIGNING}`).toBeNull();
    });
  }
  it("the walker can see a real edge (so a pass is not an empty search)", () => {
    expect(reaches("src/app/api/jobs/recommended/route.ts", SIGNING)).not.toBeNull();
  });
});
