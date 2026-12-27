/**
 * A qualified place name reaches its own entry, not an earlier entry's bare token.
 *
 * Live, 24 Dec 2026: a reader who filtered "Cambridge, UK" was served Boston's set. The registry carries the
 * qualified alias ("cambridge uk" under London, "richmond vic" under Melbourne), so the data was there and the
 * lookup could not reach it: `cityPart` threw the country away before matching, and `find` took the first hit -
 * Boston lists "cambridge", and it sits earlier in the registry than London.
 *
 * Measured across all 38 entries and 143 name+alias tokens: 4 resolved to the wrong city before this, 2 after, and
 * the 2 that remain are the Gurgaon/Gurugram pair below, where the alias and the canonical name are the same place.
 *
 * Every expectation here was taken by running resolveLocationFilter. The rows are the registry's own names; the
 * inputs are filter values, not postings.
 */
import { describe, expect, it } from 'vitest';
import { resolveLocationFilter } from '../locationFilter';

const patternsFor = (input: string) => resolveLocationFilter(input).patterns;

describe('a qualified place name resolves to its own city', () => {
  it('Cambridge, UK resolves to London, not Boston', () => {
    const patterns = patternsFor('Cambridge, UK');
    expect(patterns).toContain('london');
    expect(patterns).toContain('cambridge uk');
    // The wrong answer named explicitly, so the cell fails for the right reason if it comes back.
    expect(patterns).not.toContain('boston');
  });

  it('Richmond, VIC resolves to Melbourne, not Vancouver', () => {
    const patterns = patternsFor('Richmond, VIC');
    expect(patterns).toContain('melbourne');
    expect(patterns).toContain('richmond vic');
    expect(patterns).not.toContain('vancouver');
  });

  it('Gurgaon and Gurugram resolve to the Gurugram entry, which carries both spellings', () => {
    // The registry lists gurgaon and gurugram under BOTH Gurugram and Delhi NCR. Resolving the bare name to the
    // Gurugram entry is the set that names the place the reader typed; it is asserted as it behaves, not as the
    // alias attribution alone would suggest.
    for (const input of ['Gurgaon', 'Gurugram']) {
      const patterns = patternsFor(input);
      expect(patterns, `${input} names the city`).toContain('gurugram');
      expect(patterns, `${input} names the other spelling`).toContain('gurgaon');
    }
  });

  it('the metro set is unchanged when the reader types the metro', () => {
    const patterns = patternsFor('Delhi NCR');
    expect(patterns).toContain('delhi ncr');
    expect(patterns).toContain('gurgaon');
  });

  it('a qualified name whose city part is canonical still resolves by the city part', () => {
    // The fallback path, unchanged: no entry carries "bengaluru karnataka" as an alias, so cityPart decides.
    const patterns = patternsFor('Bengaluru, Karnataka');
    expect(patterns).toContain('bengaluru');
    expect(patterns).toContain('bangalore');
  });
});
