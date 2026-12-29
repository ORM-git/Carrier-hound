import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { stripComments } from "@/lib/testing/sourceText";
import { join, relative } from "node:path";

/**
 * Row 178, 23 Dec 2026.
 *
 * Every marketing surface linked to a bare `/signup`, so no destination was carried and /start's default
 * sent a brand-new confirmed reader to `pricing?next=/onboarding` - skipping the category step the owner
 * asked for on 18 and 19 Dec ("view job ke baad sign up ke baad catagory choose then view demo me 5 then
 * payment then onboarding"). The entries that worked were the ones where the reader already had a job;
 * the bare ones were the readers who arrived with no job in mind, which is exactly who the category step
 * exists for. No entry point in the code intends pricing, so a bare link here is a lost parameter.
 *
 * This cell scans src for a `/signup` reference with no query string. Either give it a destination or add
 * the file to ALLOWED with the reason it is not a link.
 */
const SRC = join(process.cwd(), "src");

const ALLOWED = new Map<string, string>([
  ["src/app/signup/layout.tsx", "canonical URL metadata"],
  ["src/app/signup/page.tsx", "funnel analytics path name"],
  ["src/lib/auth/returnTo.ts", "path comparison in the return-URL guard"],
  ["src/components/shell/AppIconRail.tsx", "prefetch exclusion set"],
  ["src/app/login/page.tsx", "conditional: carries `next` when the reader had one, bare only when there was none"],
  ["src/app/sitemap.ts", "the sitemap's own URL entry for the page, not a link a reader follows"],
  ["src/lib/landing/viewJobsHref.ts", "pathname comparison in the landing CTA's own guard, not a link"],
  ["src/middleware.ts", "two non-link uses: the matcher path list and the pathname comparison for session holders. The /early-access 301 now carries next=%2Fjobs, so it is not on this list"],
]);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      sourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("every entry point into /signup carries a destination", () => {
  it("has no bare /signup link outside the allowlist", () => {
    const violations: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const rel = relative(process.cwd(), file).split("\\").join("/");
      if (ALLOWED.has(rel)) continue;
      // Code only: a comment that names the path is prose, and reddening on prose teaches the next person to
      // reword their comment instead of fixing the guard.
      const lines = stripComments(readFileSync(file, "utf8")).split("\n");
      lines.forEach((line, index) => {
        // A `/signup` that is not followed by a query string, in any quote style.
        if (/\/signup(?=["'`])/.test(line)) {
          violations.push(`${rel}:${index + 1}: ${line.trim().slice(0, 120)}`);
        }
      });
    }
    expect(violations, `bare /signup entries found:\n${violations.join("\n")}`).toEqual([]);
  });
});
