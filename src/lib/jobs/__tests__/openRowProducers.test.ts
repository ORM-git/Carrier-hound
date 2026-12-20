/**
 * Row 152's guard: the open-row rule is re-derived on every path that builds a feed page.
 *
 * The defect it exists for: in one day five paths each decided, on their own, how many rows of page one a Free
 * reader gets open - the ranked page opened five, the deadline fallback opened none, a page served after a resume
 * was accepted opened all of them, the search route and the client pool path opened none, and the client fold
 * dropped one of the five the server had opened. Each was fixed where it was found, which is why finding them took a
 * day of live walks. The row's close condition is explicit: it closes on a guard that NAMES the producers and fails
 * when a sixth appears without the rule - not on a refactor that looks tidy, and not because one more path was fixed.
 *
 * So this file keeps a register. Two things are discovered from the source tree rather than trusted to a comment:
 *  - a file that can decide a row's mask (it writes `comp_masked`, or imports the masking primitive), and
 *  - a file that draws a job card (it imports the card component).
 * Every discovered file must be in PRODUCERS, with the call that applies the rule, or in EXEMPT with the reason it
 * is not a feed page. A new feed producer fails the first two tests until someone registers it and says where the
 * rule is applied - which is the whole point, because the failure mode here is silence, not a crash.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.cwd();
const SRC = join(ROOT, "src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "__tests__") continue;
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const files = sourceFiles(SRC).map((full) => ({
  path: relative(ROOT, full).split(sep).join("/"),
  text: readFileSync(full, "utf8"),
}));
const byPath = new Map(files.map((f) => [f.path, f.text]));

/** A file that can decide a row's mask: it writes the flag, or it imports the primitive that does. */
const MASK_DECISION = /comp_masked\s*:\s*(?:true|false)|withLockedFields/;
/** A file that draws a job card, i.e. a list surface a reader can see. */
const CARD_SURFACE = /from\s+["']@\/components\/jobs\/JobCard(?:Content)?["']/;

/**
 * Every path that builds a feed page. `rule` is the call in that file that applies the open-row rule; a producer
 * that stops calling it fails the third test, which is what happened on 19 Dec to the deadline fallback.
 */
const PRODUCERS: Record<string, { rule: RegExp; what: string }> = {
  "src/app/api/jobs/recommended/route.ts": {
    rule: /openRowIdsForPage\s*\(|enforceOpenRowCount\s*\(/,
    what: "the ranked page",
  },
  "src/app/api/jobs/search/route.ts": {
    rule: /openRowIdsForPage\s*\(|enforceOpenRowCount\s*\(/,
    what: "the search route",
  },
  "src/lib/jobs/deadlineFallback.ts": {
    rule: /openRowIdsForPage\s*\(/,
    what: "the deadline fallback",
  },
  "src/lib/jobs/service.ts": {
    rule: /openRowsRequestParams\s*\(/,
    what: "the client pool path, which asks the server for the page's open rows",
  },
  "src/app/jobs/page.tsx": {
    rule: /openRowsFirst\s*\(/,
    what: "the page, which keeps open rows above masked ones after its own sort",
  },
};

/**
 * Files that touch a mask or draw a card and are deliberately not feed producers. Each needs a reason, because the
 * alternative is an exemption nobody can audit.
 */
const EXEMPT: Record<string, string> = {
  "src/lib/jobs/openRows.ts": "the rule itself",
  "src/lib/jobs/lockedFields.ts": "the masking primitive itself",
  "src/lib/jobs/openingsByCard.ts": "the one-card-per-role fold, not a page producer",
  "src/app/api/jobs/demo/route.ts": "the demo surface, which opens its own three by the 18-19 Dec product decision",
  "src/lib/demo/demoCorpusPage.ts": "the demo sample's rows",
  "src/lib/demo/demoCard.ts": "the demo card shape",
  "src/components/landing/LandingJobsPreview.tsx": "the landing preview, which has no reader plan and no mask",
  "src/lib/tracker/storage.ts": "reads back an application the reader already saved",
  "src/components/dashboard/WhyMatchPanel.tsx": "passes a row's existing mask through to a panel",
};

const registered = new Set(Object.keys(PRODUCERS));
const exempt = new Set(Object.keys(EXEMPT));

describe("every path that builds a feed page is in the register", () => {
  it("a file that can decide a row's mask is a producer or has a stated reason it is not", () => {
    const discovered = files
      .filter((f) => MASK_DECISION.test(f.text))
      .map((f) => f.path)
      .filter((p) => !registered.has(p) && !exempt.has(p));
    // A new feed producer lands here. Register it in PRODUCERS with the call that applies the open-row rule, or in
    // EXEMPT with the reason it serves no feed page - do not delete the assertion to make it pass.
    expect(discovered).toEqual([]);
  });

  it("a file that draws a job card is a producer or has a stated reason it is not", () => {
    const discovered = files
      .filter((f) => CARD_SURFACE.test(f.text))
      .map((f) => f.path)
      .filter((p) => !registered.has(p) && !exempt.has(p));
    expect(discovered).toEqual([]);
  });

  it("every registered producer still applies the rule", () => {
    const missing = Object.entries(PRODUCERS)
      .filter(([path, spec]) => {
        const text = byPath.get(path);
        return !text || !spec.rule.test(text);
      })
      .map(([path, spec]) => `${path} (${spec.what})`);
    expect(missing).toEqual([]);
  });

  it("every exempt file still exists, so the list cannot rot", () => {
    const gone = [...exempt].filter((path) => !byPath.has(path));
    expect(gone).toEqual([]);
  });
});
