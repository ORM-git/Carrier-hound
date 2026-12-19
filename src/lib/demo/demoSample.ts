/**
 * The guest demo's pinned sample.
 *
 * Owner, 16 Dec 2026, on being asked whether the demo should stay behind login or open to guests: open it, with the
 * order View job -> category -> demo -> signup -> payment -> onboarding and resume. Main's constraint, and the reason
 * this file exists rather than a query: no guest request may touch the job corpus. The demo is public, the corpus is
 * not.
 *
 * So the sample is a fixed list, generated from the newest active rows - one per company, spread over the categories
 * the chooser offers - and committed as src/lib/demo/demoSample.generated.json. A guest request reads that file and
 * nothing else. scripts/generate-demo-sample.mjs rebuilds it; the daily refresh moves to a scheduled job next, which
 * will write the same shape.
 *
 * Three properties this file is responsible for:
 *
 * 1. Nothing enumerable. The object holds a fixed list and the readers below take a slice of it. There is no cursor,
 *    no offset, no limit parameter, and no path that returns more than the sample holds.
 * 2. Honest about absence. If the object is missing - the job has not run yet, or storage is unreadable - the answer is
 *    null and the caller shows an empty state. It is never "fall back to the live query", which would put the corpus
 *    behind a public URL the first time the cron is late.
 * 3. Frozen between refreshes. Every guest in a day sees the same rows, so the demo a reader describes to someone else
 *    is the demo that person will see.
 *
 * A committed file rather than a table or a bucket: a table is a schema change, and the owner's rule is that those are
 * his, one at a time. The file has the property that matters most tonight - a guest request cannot reach the corpus
 * through it even if every other guard fails.
 */

import generatedSample from "./demoSample.generated.json";

/**
 * One entry in the sample: the corpus row the card is built from, plus the two fields the picker needs. The card itself
 * is built at read time by toDemoCard (src/lib/demo/demoCard.ts), the same builder the signed-in path uses - so there
 * is one card builder and no second mapper to drift from it.
 */
export type DemoSampleRow = {
  id: string;
  category: string;
  postedAt: string | null;
  /**
   * The corpus row, as the daily job read it, with apply_url deleted before it was written.
   *
   * The stored thing is the row, not a finished card, for one reason: a `.mjs` generator cannot import the app's
   * TypeScript card builder, so a stored card would have to be assembled by a second mapper in the script - exactly the
   * drift this design exists to prevent, and the first draft of the script did drift: its cards were missing
   * comp_masked, country, type and the rest of the fields the tour renders. Storing the row and building the card at
   * read time through toDemoCard means there is one builder, and the guest card is the signed-in card field for field.
   *
   * apply_url is removed before the row is written, not when it is served: main's decision on 16 Dec 2026 is that a
   * guest's Apply is a signup button with no URL behind it, and a URL that is not in the public object cannot be read
   * out of it by anyone. The signed-in follow-up screen builds its own cards from its own authenticated read, so it
   * keeps its apply links.
   */
  row: Record<string, unknown>;
};

export type DemoSample = {
  /** Bumped when the shape changes, so a stale object is ignored rather than misread. */
  version: 1;
  /** When the job built this list. Guests see the same rows until the next one. */
  generatedAt: string;
  rows: DemoSampleRow[];
};

export const DEMO_SAMPLE_VERSION = 1;
/** How many rows the daily job keeps. Ten of them are shown per tour; the rest exist so every category has something. */
export const DEMO_SAMPLE_SIZE = 25;
/** The bucket the logos already live in, so no new storage surface is introduced. */
export const DEMO_SAMPLE_BUCKET = "company-logos";
export const DEMO_SAMPLE_OBJECT = "demo/sample-v1.json";

/** Is this the shape we wrote? A stored object from an older version is ignored, not guessed at. */
export function isDemoSample(value: unknown): value is DemoSample {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.version !== DEMO_SAMPLE_VERSION) return false;
  if (typeof record.generatedAt !== "string") return false;
  if (!Array.isArray(record.rows) || record.rows.length === 0) return false;
  return record.rows.every((row) => {
    if (!row || typeof row !== "object") return false;
    const r = row as Record<string, unknown>;
    return (
      typeof r.id === "string" &&
      r.id.length > 0 &&
      typeof r.category === "string" &&
      Boolean(r.row) &&
      typeof r.row === "object"
    );
  });
}

/**
 * The sample, as committed, or null.
 *
 * Null means there is nothing to serve - the generated file has not been filled yet - and the caller shows an honest
 * empty state. It never means "go and query the corpus": that fallback is the one thing this module exists to prevent.
 *
 * `env` is the Cloudflare runtime environment. Nothing is read from it today, because the sample is the committed file;
 * it is accepted here because this is the read path a binding would arrive through, and stripping it at the call sites
 * would hide that (main, 16 Dec 2026). The underscore keeps the unused-parameter rule quiet while the intent stays
 * visible - and this is the parameter whose absence turned a green suite and a red type check into two different
 * answers about the same patch.
 */
export function readDemoSample(_env?: Record<string, any>): DemoSample | null {
  return isDemoSample(generatedSample) ? (generatedSample as DemoSample) : null;
}

/**
 * The rows a tour shows, from the sample only.
 *
 * A named category shows that category's rows and nothing else - fewer than the count, or none. It is deliberately not
 * topped up from other categories (main, 19 Dec 2026): the owner picked Sales in onboarding and the feed showed
 * Engineering, and padding a thin category with unrelated rows puts the same defect on the surface that sells the
 * product. A category the sample cannot cover is a gap to report, never a different function's jobs.
 *
 * This ships with the rebuilt sample rather than before it: with the old 25-row sample it would have left whole picker
 * categories showing an empty demo, which is a broken funnel rather than an honest one.
 */
export function pickFromSample(sample: DemoSample, category: string, count: number): DemoSampleRow[] {
  const wanted = category.trim();
  const rows = sample.rows.filter((row) => row && row.id);
  if (wanted) {
    return rows.filter((row) => row.category === wanted).slice(0, count);
  }
  // No category: one from each category first, so the tour opens on a spread rather than five rows of the same field.
  const seen = new Set<string>();
  const spread: DemoSampleRow[] = [];
  const remainder: DemoSampleRow[] = [];
  for (const row of rows) {
    if (!seen.has(row.category)) {
      seen.add(row.category);
      spread.push(row);
    } else {
      remainder.push(row);
    }
  }
  return [...spread, ...remainder].slice(0, count);
}
