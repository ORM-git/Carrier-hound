/**
 * City alias spelling pairs in the location filter.
 *
 * What this pins: for a city whose registry entry carries more than one spelling, either spelling resolves to a set
 * that names both spellings explicitly, so a row written either way is matched whichever one the reader typed. The
 * pairs are the accent pairs the registry carries (Munich / München, Sao Paulo / São Paulo), which no existing suite
 * covers: the suites in this folder already pin Bengaluru / Bangalore, the Gurgaon / Gurugram expansion and the Delhi
 * NCR metro.
 *
 * Both spellings are asserted by name rather than inferred from set equality: equal sets plus "contains the city name"
 * would still pass if the second spelling vanished and an unrelated alias took its place. The matcher here keeps the
 * accented and unaccented forms as separate patterns rather than normalising them, so the set is the right place to
 * assert.
 *
 * The inputs are invented filter values, not postings, board exports or customer records. The city names themselves
 * are the registry's own data, which is what the function resolves.
 *
 * Every expectation was taken by running resolveLocationFilter, and the file says nothing beyond what these rows show.
 */
import { describe, expect, it } from 'vitest';
import { resolveLocationFilter } from '../locationFilter';

/** The pattern set a filter value resolves to. */
function patternsFor(input: string): string[] {
  return resolveLocationFilter(input).patterns;
}

describe('a city with two spellings resolves to both of them from either one', () => {
  it.each([
    { ascii: 'Munich', accented: 'München', spellings: ['munich', 'münchen'] },
    { ascii: 'Sao Paulo', accented: 'São Paulo', spellings: ['sao paulo', 'são paulo'] },
  ])('$ascii and $accented each name both spellings', ({ ascii, accented, spellings }) => {
    for (const input of [ascii, accented]) {
      const patterns = patternsFor(input);
      for (const spelling of spellings) {
        expect(patterns, `${input} must name ${spelling}`).toContain(spelling);
      }
      // The set is a set: no spelling is listed twice, so the match clause cannot grow duplicates.
      expect(new Set(patterns).size, `${input} has no duplicate pattern`).toBe(patterns.length);
    }
  });

  it('does not depend on casing', () => {
    expect(new Set(patternsFor('MUNICH'))).toEqual(new Set(patternsFor('munich')));
    expect(new Set(patternsFor('SÃO PAULO'))).toEqual(new Set(patternsFor('são paulo')));
  });
});
