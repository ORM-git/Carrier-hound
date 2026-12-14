import type { NormalizedJob } from '../../types';

/**
 * One employer's own careers page that no generic adapter can read: a listing shaped in a way the shared
 * parsers do not cover (a JSON block written by hand, a table of vacancies, a page rendered from a Next.js
 * payload). Each site is one module here, with the parse function exported for tests and a fixture captured
 * from the live page, so a test never depends on the site being up.
 *
 * Contract for every site module:
 * - `parse` reads only what the page states. No salary, posted date or apply URL is derived from a guess.
 * - A page that no longer matches throws with a reason naming the site. It never returns a short or empty list:
 *   an empty list would retire live postings, and a changed page is a failed source, not an empty board.
 * - `key` is the source target: a source row with type `site_adapter` and target `mphatek` runs this module.
 */
export interface SiteAdapter {
  readonly key: string;
  readonly company: string;
  /** The page the fixture was captured from. */
  readonly url: string;
  /** Fixture path, relative to scripts/adapters/fixtures/sites/. */
  readonly fixture: string;
  parse(html: string, pageUrl?: string): NormalizedJob[];
}
