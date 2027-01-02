// Static guard: every user-facing read of jobs / jobs_public applies VISIBLE_SOURCE_FILTER right after select().
// Covers sites the behaviour tests do not drive (top10, radar, ticker, suggest, globe, digest, client list/facets)
// and the Netlify copies of the API routes.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../../..");
// file -> expected number of filtered job reads
const SITES: Record<string, number> = {
  "src/lib/api/jobs.ts": 2,
  "src/lib/jobs/service.ts": 6,
  "src/app/api/jobs/search/route.ts": 2,
  "src/app/api/jobs/pro/route.ts": 4,
  // 3 since 2 Jan 2027 (row 685): the deeper read that fills the pool when the newest 120 leave too few rows. It
  // carries VISIBLE_SOURCE_FILTER like the other two - the count moves, the rule does not.
  "src/app/api/jobs/top10/route.ts": 3,
  // 4 since 22 Dec, down from 7. The drop is not a lost filter: the section/pill filter made the route serve both the
  // table and the filter RPC from one place, feedSource(), and the three reads that used to name the table now call it.
  // A count of 4 would hide them, so the block below follows feedSource() the same way this map follows .from().
  // 5 since 24 Dec: the company-mark read. It serves a logo onto rows already on the page rather than selecting a
  // page itself, and it carries VISIBLE_SOURCE_FILTER like every other read here - the count moves, the rule does not.
  "src/app/api/jobs/recommended/route.ts": 5,
  "src/lib/jobs/deadlineFallback.ts": 1,
  "src/app/api/jobs/suggest/route.ts": 1,
  // 0 since 21 Dec: the corpus count moved into src/lib/jobs/activeJobsCount.ts, listed below. The route no longer
  // reads jobs itself, and the guard still covers the read where it lives.
  "src/app/api/stats/route.ts": 0,
  "src/lib/jobs/activeJobsCount.ts": 1,
  "src/lib/jobs/radarAggregate.ts": 1,
  "src/app/api/ticker/route.ts": 1,
  "src/app/api/radar/jobs/route.ts": 1,
  "src/lib/cron/dailyDigestCron.ts": 1,
  "netlify/functions/jobs-pro.ts": 3,
  "netlify/functions/jobs-search.ts": 2,
  // 4 since 2 Jan 2027 (row 685): the same deeper read in the Netlify twin.
  "netlify/functions/jobs-top10.ts": 4,
  "netlify/functions/stats.ts": 1,
  "netlify/functions/ticker.ts": 1,
};
const READ = /\.from\(\s*(?:["'`]jobs(?:_public)?["'`]|targetTable)\s*\)/g;

describe("every app read of jobs applies the source policy", () => {
  for (const [file, expected] of Object.entries(SITES)) {
    it(file, () => {
      const src = readFileSync(path.join(ROOT, file), "utf8");
      const reads = Array.from(src.matchAll(READ));
      expect(reads.length).toBe(expected);
      for (const m of reads) {
        // The filter must follow this read's select(...) before the statement ends.
        const tail = src.slice(m.index!, m.index! + 1200);
        const stmt = tail.slice(0, tail.search(/;\s*\n/) + 1 || tail.length);
        // One line may name the table without the filter, and only one: the body of the recommended route's
        // feedSource() factory, which returns the table read its callers then filter. The next block proves every
        // caller does, and the exact-literal match means any other unfiltered read still fails here.
        if (stmt === ".from(targetTable);") continue;
        expect(stmt, `${file}: ${stmt.slice(0, 80)}`).toContain(".or(VISIBLE_SOURCE_FILTER)");
      }
    });
  }
});

// feedSource() is the recommended route's single source for a page read: the filter RPC when a job-function filter is
// active, the table otherwise. A count of direct .from() reads cannot see a read that goes through it, so it is
// followed here in its own right. Both halves matter: the count catches a read that skips the source, and the filter
// assertion catches a source whose caller dropped VISIBLE_SOURCE_FILTER.
describe("the recommended route's feedSource() reads are filtered", () => {
  const file = "src/app/api/jobs/recommended/route.ts";
  const src = readFileSync(path.join(ROOT, file), "utf8");
  const reads = Array.from(src.matchAll(/feedSource\(\)/g));

  it("every read that goes through feedSource() applies the source policy", () => {
    // 5, and each one is a page read: the deadline fallback, the by-id refill, the cheap plan and its sibling, and the
    // pool city rows (the guest city read that fetches its 100-id batches back from `jobs`, 30 Dec 2026).
    expect(reads.length).toBe(5);
    for (const m of reads) {
      const tail = src.slice(m.index!, m.index! + 1200);
      const stmt = tail.slice(0, tail.search(/;\s*\n/) + 1 || tail.length);
      expect(stmt, `${file}: ${stmt.slice(0, 80)}`).toContain(".or(VISIBLE_SOURCE_FILTER)");
    }
  });
});

// The retained-today count is deliberately raw (no source/active/status filter). Pin that exemption to the one
// helper module and require both stats entry points to use it rather than an inline unfiltered read.
describe("retained-today raw count exemption", () => {
  const helper = readFileSync(path.join(ROOT, "src/lib/api/retainedJobsToday.ts"), "utf8");
  it("helper has exactly one raw jobs read with no source/active/status filter", () => {
    const reads = Array.from(helper.matchAll(READ));
    expect(reads.length).toBe(1);
    expect(helper).not.toMatch(/VISIBLE_SOURCE_FILTER|\.or\(|\.eq\(\s*["'`](?:is_active|status)/);
    expect(helper).toMatch(/\.from\("jobs"\)/);
  });
  for (const f of ["src/app/api/stats/route.ts", "netlify/functions/stats.ts"]) {
    it(`${f} uses the helper`, () => {
      expect(readFileSync(path.join(ROOT, f), "utf8")).toContain("countRetainedJobsToday(");
    });
  }
});
