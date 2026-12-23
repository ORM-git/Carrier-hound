import { careersTableSite } from './careersTable';

/**
 * Deque Systems (deque.com/company/careers/) - one `careers-list__sections` table, columns
 * Position | Department | Location. Each row also carries a display:none mobile duplicate of itself, which
 * the parser skips by class; without that skip every posting would be counted twice.
 */
export const dequeSite = careersTableSite({
  key: 'deque',
  company: 'Deque Systems',
  companySlug: 'deque',
  url: 'https://www.deque.com/company/careers/',
  fixture: 'deque-careers.html',
  currency: 'USD',
});
