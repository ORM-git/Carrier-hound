import { careersTableSite } from './careersTable';

/**
 * FlexTrade (flextrade.com/careers/) - one `careers-table` per department, seven of them on the page, each
 * with its own caption and header row (Open Opportunities | Location | Apply Link). Rows are <th scope="row">
 * rather than <td>, which is why the parser reads both.
 */
export const flextradeSite = careersTableSite({
  key: 'flextrade',
  company: 'FlexTrade',
  companySlug: 'flextrade',
  url: 'https://flextrade.com/careers/',
  fixture: 'flextrade-careers.html',
  currency: 'USD',
});
