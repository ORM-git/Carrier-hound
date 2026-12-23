import { careersTableSite } from './careersTable';

/**
 * Adscrey (adscrey.com/pages/career) - one `career-table`, columns
 * Role | Job Description | Experience | Department | Location | Openings | Apply. The title lives in
 * span.role-title and the apply link in .btn-apply, both read by the family parser.
 */
export const adscreySite = careersTableSite({
  key: 'adscrey',
  company: 'Adscrey Growth Marketing Agency',
  companySlug: 'adscrey',
  url: 'https://adscrey.com/pages/career',
  fixture: 'adscrey-careers.html',
  currency: 'INR',
});
