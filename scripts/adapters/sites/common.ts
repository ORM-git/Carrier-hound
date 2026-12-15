import { createHash } from 'crypto';
import { normalizeDate } from '../../utils/sanitizer';

/**
 * Shared helpers for the per-site adapters. Deliberately small: these parsers read one known page each, and
 * anything cleverer than entity decoding and tag stripping belongs in that site's own module.
 */

export function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&middot;/g, '·')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/** Visible text of an HTML fragment, one line per block, entities decoded. */
export function textOf(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h\d|tr|td)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function squash(s: string): string {
  return decodeEntities(s).replace(/\s+/g, ' ').trim();
}

/** Stable per-site id, so a posting keeps its identity across runs even when the page order changes. */
export function jobId(site: string, ...parts: string[]): string {
  return `${site}-${createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16)}`;
}

/**
 * A page's stated posting day as an ISO date, or null. Delegates to the pipeline's own normalizeDate, which
 * already resolves month-name and US-style dates in UTC (a date-only value becomes that day at UTC midnight,
 * never local midnight), and rejects a date in the future rather than stamping it.
 */
export function parsePostedDate(raw: string): string | null {
  const iso = normalizeDate(squash(raw));
  if (!iso) return null;
  return Date.parse(iso) <= Date.now() ? iso : null;
}
