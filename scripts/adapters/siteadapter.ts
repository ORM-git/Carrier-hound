import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { getSiteAdapter } from './sites';

/**
 * Dispatcher for the per-site adapters: one source type, one module per employer's own careers page.
 *
 * target = the site key registered in scripts/adapters/sites/index.ts ("mphatek", "ascenthr", ...). The site
 * module owns the URL and the parse; this class owns the fetch and the error contract, so a site whose markup
 * changed fails with its own key in the message and the sweep for every other source keeps running.
 *
 * Failures are loud and named, never empty: a parser that finds nothing throws, because an empty result would
 * be read downstream as "this board has no jobs" and retire live postings.
 */
export class SiteAdapterAdapter implements SourceAdapter {
  readonly type = 'site_adapter';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const key = source.target.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(key)) throw new Error(`site_adapter: bad target "${source.target}"`);
    const site = getSiteAdapter(key);
    if (!site) throw new Error(`site_adapter:${key}: no adapter registered for this site`);

    const html = await politeFetchText(site.url);
    if (!html || html.length < 200) throw new Error(`site_adapter:${key}: empty response from ${site.url}`);

    let rows: NormalizedJob[];
    try {
      rows = site.parse(html, site.url);
    } catch (err) {
      throw new Error(`site_adapter:${key}: ${(err as Error).message}`);
    }
    if (!Array.isArray(rows) || rows.length === 0) throw new Error(`site_adapter:${key}: parsed no rows`);

    if (ctx?.report) {
      ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: rows.length });
    }
    const company = source.name.trim();
    return company ? rows.map((r) => ({ ...r, company })) : rows;
  }
}
