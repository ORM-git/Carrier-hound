import { describe, expect, it } from 'vitest';
import { MASKED_COMPANY_PLACEHOLDER, radarCompanyName } from '../radarCompanies';

describe('radarCompanyName', () => {
  it('still masks the paid-view placeholder', () => {
    expect(radarCompanyName(MASKED_COMPANY_PLACEHOLDER)).toBeNull();
    expect(radarCompanyName('  ')).toBeNull();
    expect(radarCompanyName(null)).toBeNull();
  });

  it('never returns an unnamed employer, which is what put Emp 1 at the top of finance', () => {
    expect(radarCompanyName('Emp 1')).toBeNull();
    expect(radarCompanyName('Stealth Startup')).toBeNull();
    expect(radarCompanyName('Confidential')).toBeNull();
    expect(radarCompanyName('DO NOT USE Default')).toBeNull();
  });

  it('keeps real employers, including the ones a loose rule would eat', () => {
    expect(radarCompanyName('Stripe')).toBe('Stripe');
    expect(radarCompanyName('TestPros')).toBe('TestPros');
    expect(radarCompanyName('Coupang')).toBe('Coupang');
  });
});
