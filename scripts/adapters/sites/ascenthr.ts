import { vacancyTableSite } from './vacancyTable';

/**
 * AscentHR (ascent-hr.com/careers/) - the `vacancy_table` family, see vacancyTable.ts for the parser.
 * Columns: Job Posting Title (link) | Location | Department | Date.
 */
export const ascenthrSite = vacancyTableSite({
  key: 'ascenthr',
  company: 'AscentHR',
  companySlug: 'ascenthr',
  url: 'https://ascent-hr.com/careers/',
  fixture: 'ascenthr-careers.html',
  currency: 'INR',
});
