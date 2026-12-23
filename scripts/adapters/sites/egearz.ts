import { careersTableSite } from './careersTable';

/**
 * Egearz (egearz.co/career) - one `career-table`, columns
 * Position | Education | Location | Experience Required | Apply Now. The Apply link is javascript:void(0)
 * opening an on-page modal, so there is no per-role URL to point at: apply_url is the careers page itself,
 * and education and experience are carried in the description.
 */
export const egearzSite = careersTableSite({
  key: 'egearz',
  company: 'Egearz',
  companySlug: 'egearz',
  url: 'https://egearz.co/career',
  fixture: 'egearz-careers.html',
  currency: 'INR',
});
