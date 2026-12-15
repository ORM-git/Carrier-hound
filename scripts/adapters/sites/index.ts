import type { SiteAdapter } from './types';
import { mphatekSite } from './mphatek';
import { ascenthrSite } from './ascenthr';
import { capitalNumbersSite } from './capitalnumbers';
import { magiSite } from './magi';
import { flextradeSite } from './flextrade';
import { dequeSite } from './deque';
import { adscreySite } from './adscrey';
import { egearzSite } from './egearz';

/**
 * Per-site adapters, keyed by source target. Adding a site means adding its module here and one row to the
 * source config; nothing else in the pipeline changes. Several sites share one parser family
 * (`vacancy_table`: ascenthr, magi - `careers-table`: flextrade, deque, adscrey, egearz) while keeping
 * separate keys, so a markup change fails one source and leaves the rest of the family running.
 */
export const siteAdapters: Record<string, SiteAdapter> = {
  [mphatekSite.key]: mphatekSite,
  [ascenthrSite.key]: ascenthrSite,
  [capitalNumbersSite.key]: capitalNumbersSite,
  [magiSite.key]: magiSite,
  [flextradeSite.key]: flextradeSite,
  [dequeSite.key]: dequeSite,
  [adscreySite.key]: adscreySite,
  [egearzSite.key]: egearzSite,
};

export function getSiteAdapter(key: string): SiteAdapter | null {
  return siteAdapters[key.trim().toLowerCase()] || null;
}

export type { SiteAdapter };
export { mphatekSite, ascenthrSite, capitalNumbersSite, magiSite, flextradeSite, dequeSite, adscreySite, egearzSite };
