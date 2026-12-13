import { describe, it, expect } from 'vitest';
import {
  classifySourcePay,
  classifySalaryCoverage,
  isParserGap,
} from '../sourcePay';

// Shapes below are copied from live list responses (row 22 evidence, 10 Dec): the four adapters that
// publish pay, one that does not, and a payload we cannot inspect.

const greenhousePublished = {
  id: 1,
  title: 'Backend Engineer',
  pay_input_ranges: [{ min_cents: 12000000, max_cents: 16000000, currency_type: 'USD', title: 'USD' }],
};

const ashbyPublished = {
  id: 'abc',
  title: 'Data Engineer',
  compensation: {
    compensationTierSummary: '$140K - $180K',
    summaryComponents: [{ compensationType: 'Salary', interval: 'YEAR', minValue: 140000, maxValue: 180000, currencyCode: 'USD' }],
  },
};

const leverPublished = {
  id: 'lev-1',
  text: 'Product Designer',
  salaryRange: { min: 90000, max: 120000, currency: 'USD', interval: 'per-year-salary' },
};

const recruiteePublished = {
  id: 42,
  title: 'Support Engineer',
  salary: { min: 60000, max: 80000, currency: 'EUR', period: 'year' },
};

const workableSilent = {
  id: 'w-1',
  title: 'Operations Lead',
  description: '<p>We offer a great team.</p>',
};

describe('classifySourcePay', () => {
  it('sees pay in each of the four shapes that publish it', () => {
    expect(classifySourcePay(greenhousePublished)).toBe('published');
    expect(classifySourcePay(ashbyPublished)).toBe('published');
    expect(classifySourcePay(leverPublished)).toBe('published');
    expect(classifySourcePay(recruiteePublished)).toBe('published');
  });

  it('calls a payload with no pay field source silence, not a parse failure', () => {
    expect(classifySourcePay(workableSilent)).toBe('absent');
  });

  it('does not mistake a pay word with no amount for published pay', () => {
    expect(classifySourcePay({ title: 'Engineer', salary: 'Competitive', compensation: 'DOE' })).toBe('absent');
  });

  it('reads a pay field that only carries a formatted string', () => {
    expect(classifySourcePay({ title: 'Engineer', salary_text: 'INR 18,00,000 - 24,00,000 per year' })).toBe('published');
    expect(classifySourcePay({ title: 'Engineer', compensation: { summary: '$120K - $150K' } })).toBe('published');
  });

  it('treats a non-object payload as uninspectable rather than silent', () => {
    expect(classifySourcePay('<position><name>Engineer</name></position>')).toBe('uninspectable');
    expect(classifySourcePay(null)).toBe('uninspectable');
  });
});

describe('classifySalaryCoverage', () => {
  it('separates read pay from published-but-unread pay', () => {
    expect(classifySalaryCoverage(greenhousePublished, 120000, 160000)).toBe('published_parsed');
    expect(classifySalaryCoverage(greenhousePublished, null, null)).toBe('published_unparsed');
  });

  it('calls absent pay source silence whatever the parser did', () => {
    expect(classifySalaryCoverage(workableSilent, null, null)).toBe('source_silent');
  });

  it('does not classify an uninspectable payload as silence', () => {
    expect(classifySalaryCoverage('<rss><item/></rss>', null, null)).toBe('unverified');
  });

  it('marks only published-but-unread as a parser gap', () => {
    expect(isParserGap('published_unparsed')).toBe(true);
    expect(isParserGap('published_parsed')).toBe(false);
    expect(isParserGap('source_silent')).toBe(false);
    expect(isParserGap('unverified')).toBe(false);
  });
});
