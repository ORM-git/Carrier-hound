/**
 * Does the source publish pay at all?
 *
 * Issues doc row 22: salary coverage was being read as a parsing failure when it is mostly source
 * silence. Four adapters publish pay in their list response and eight do not, so "only 18% of jobs
 * have salary" is mostly a property of the source mix, not of the parser.
 *
 * This module answers the question the parser cannot: whether the payload carried a pay field in the
 * first place. Paired with the adapter's own parse result it gives three honest buckets:
 *
 *   published_parsed    the source published pay and we read it
 *   published_unparsed  the source published pay and we did not read it  <- the only parser bug
 *   source_silent       the source published no pay at all
 *
 * A payload we cannot inspect (XML, RSS, HTML) is `uninspectable`, never `absent`: claiming silence
 * for a shape we did not read would hide exactly the parser bug this is meant to expose.
 */

export type SourcePayPresence = 'published' | 'absent' | 'uninspectable';

export type SalaryCoverageClass = 'published_parsed' | 'published_unparsed' | 'source_silent' | 'unverified';

/**
 * Field names that carry pay in a list response. Kept broad on purpose: a key this list misses would
 * turn a parser bug into a false "source silent", which is the error row 22 warns about.
 */
const PAY_FIELD_KEYS = new Set([
  'salary',
  'salaryrange',
  'salary_range',
  'salarymin',
  'salarymax',
  'salary_min',
  'salary_max',
  'salaryamount',
  'salary_amount',
  'salarytext',
  'salary_text',
  'pay',
  'payrange',
  'pay_range',
  'paymin',
  'paymax',
  'pay_input_ranges',
  'payinputranges',
  'paytransparency',
  'compensation',
  'compensationtiers',
  'compensationtier',
  'compensationrange',
  'compensation_range',
  'compensationsummary',
  'remuneration',
  'rate',
  'rate_range',
  'wage',
  'wages',
  'hourlyrate',
  'annualsalary',
]);

/** Amount-bearing child keys inside a pay field. */
const AMOUNT_KEYS = new Set([
  'min',
  'max',
  'min_cents',
  'max_cents',
  'minvalue',
  'maxvalue',
  'minvalueusd',
  'maxvalueusd',
  'minamount',
  'maxamount',
  'min_amount',
  'max_amount',
  'amount',
  'value',
  'from',
  'to',
  'low',
  'high',
]);

const AMOUNT_IN_TEXT = /(?:[$€£₹¥₩₽]\s?\d|\b(?:USD|EUR|GBP|INR|CAD|AUD|SGD|CHF|NZD|BRL|MXN|ZAR|AED|PLN|SEK|NOK|DKK)\b\s?\d|\d[\d,.]*\s?(?:k|K|lakh|lac|lpa|LPA|cr|crore)\b)/;

function isPositiveNumber(v: unknown): boolean {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function hasPayAmount(node: unknown, depth = 0): boolean {
  if (depth > 6) return false;
  if (typeof node === 'number') return isPositiveNumber(node);
  if (typeof node === 'string') return AMOUNT_IN_TEXT.test(node);
  if (Array.isArray(node)) return node.some((n) => hasPayAmount(n, depth + 1));
  if (node && typeof node === 'object') {
    return Object.entries(node as Record<string, unknown>).some(([k, v]) => {
      if (AMOUNT_KEYS.has(k.toLowerCase())) {
        if (isPositiveNumber(v)) return true;
        if (typeof v === 'string' && AMOUNT_IN_TEXT.test(v)) return true;
      }
      return hasPayAmount(v, depth + 1);
    });
  }
  return false;
}

/**
 * Walk one raw list-response item and say whether it carried a pay field with an amount.
 *
 * Only plain objects can be inspected. A string payload (XML, RSS, HTML) is `uninspectable`.
 */
export function classifySourcePay(raw: unknown): SourcePayPresence {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return 'uninspectable';
  const entries = Object.entries(raw as Record<string, unknown>);
  for (const [key, value] of entries) {
    if (!PAY_FIELD_KEYS.has(key.toLowerCase())) continue;
    if (value === null || value === undefined) continue;
    if (hasPayAmount(value)) return 'published';
  }
  return 'absent';
}

/**
 * Combine the source's own pay presence with what the adapter produced.
 *
 * `parsedMin`/`parsedMax` are the adapter's salary bounds for the same item; anything numeric and
 * positive counts as read.
 */
export function classifySalaryCoverage(
  raw: unknown,
  parsedMin: number | null | undefined,
  parsedMax: number | null | undefined,
): SalaryCoverageClass {
  const presence = classifySourcePay(raw);
  if (presence === 'uninspectable') return 'unverified';
  const parsed = isPositiveNumber(parsedMin) || isPositiveNumber(parsedMax);
  if (presence === 'published') return parsed ? 'published_parsed' : 'published_unparsed';
  return 'source_silent';
}

/** True only for the bucket that is a real parser bug. */
export function isParserGap(cls: SalaryCoverageClass): boolean {
  return cls === 'published_unparsed';
}
