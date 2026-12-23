import { vacancyTableSite } from './vacancyTable';

/**
 * Magi (magiconsult.com/careers/) - same `vacancy_table` plugin as AscentHR, different employer, so it is its
 * own source key on the shared parser: a markup change at Magi fails `site_adapter:magi` and AscentHR keeps
 * running.
 *
 * The dates the page prints are old (July 2025 at capture). posted_at is kept as printed, so the ordinary
 * posted-date rule can retire these rows on its own; nothing here renews them by pretending they are new.
 */
export const magiSite = vacancyTableSite({
  key: 'magi',
  company: 'Magi',
  companySlug: 'magi',
  url: 'https://magiconsult.com/careers/',
  fixture: 'magi-careers.html',
  currency: 'INR',
});
