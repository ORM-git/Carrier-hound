/**
 * A company field must name an employer, never the source that carried the row.
 *
 * Two different failures made this necessary on 12 Dec 2026. A source put its own identity into the
 * company field (arbeitnow rows whose company was the feed's own brand), and a source carried partner
 * brands the same way: Weekday 1, Cxg, Huzzle, Jobgether and Jobtome are feed names, not employers, and
 * they had become 11 companies with 2,184 active jobs between them.
 *
 * The rule: a company name that matches the source's own type, host or configured name is not a company,
 * and neither is a brand listed for that source below. Everything else passes untouched - a real employer
 * that happens to share a board's name (Shine, Upwork, Adzuna, Built In, Y Combinator, Jobscan) is not
 * affected, because those names are not any source's own identity.
 */
import type { SourceConfig } from '../types';

/** Feed and partner brands that appear in a source's company field but are not employers. */
const SOURCE_SELF_BRANDS: Record<string, string[]> = {
  arbeitnow: ['arbeitnow', 'weekday', 'weekday1', 'cxg', 'huzzle', 'jobgether', 'jobtome'],
};

function normalise(value: string): string {
  return (value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The registrable root of a target host, so "www.arbeitnow.com/api/..." and "arbeitnow" both match. */
function hostRoot(target: string): string {
  const host = (target || '').replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
  const parts = host.split('.').filter(Boolean);
  if (parts.length >= 2) return normalise(parts[parts.length - 2]);
  return normalise(parts[0] || '');
}

/**
 * Sources that carry MANY employers in one feed. Only for these does a company equal to the source's own
 * name, type or host mean "the feed talking about itself". A per-company ATS board is the opposite case: its
 * config is {name: "1Password", type: "ashby", target: "1password"}, so its own rows name the source by
 * design, and comparing them would drop every row on 13,594 of our 20,063 boards.
 */
const MULTI_EMPLOYER_SOURCES = new Set(['arbeitnow', 'remoteok', 'remotive', 'weworkremotely']);

/**
 * True when this company value is the source talking about itself rather than naming an employer.
 * Two instruments, in order of what actually caught the defect:
 *   1. the per-source brand list, which is what found the five artifact companies;
 *   2. for multi-employer feeds only, the source's own type, name and target host root.
 */
export function isSourceSelfCompany(company: string, source: Pick<SourceConfig, 'type' | 'target' | 'name'>): boolean {
  const value = normalise(company);
  if (!value) return false;
  const candidates = new Set<string>();
  for (const brand of SOURCE_SELF_BRANDS[source.type] || []) candidates.add(normalise(brand));
  if (MULTI_EMPLOYER_SOURCES.has(source.type)) {
    // The source's type and its HOST - never its configured name, which is just our label for the feed
    // ("Fixture" in the in-tree fixture) and says nothing about who the feed is.
    candidates.add(normalise(source.type));
    candidates.add(hostRoot(source.target || ''));
  }
  candidates.delete('');
  if (candidates.has(value)) return true;
  // "Weekday 1" is the same brand as "Weekday": compare with trailing digits removed, on both sides.
  const trimmed = value.replace(/\d+$/, '');
  for (const c of candidates) {
    if (c && (c === trimmed || c.replace(/\d+$/, '') === trimmed)) return true;
  }
  return false;
}
