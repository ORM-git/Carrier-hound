/**
 * The empty state names the filters that are actually narrowing the list.
 *
 * Owner decision, 14 Dec: the copy named "search keyword, work model, or level" and never salary, so a reader whose
 * list was emptied by a Min Salary floor was pointed at three filters that were not the cause.
 *
 * The labels come from activeFilterLabels, which reads the same values activeFilterGroupCount counts, so the sentence
 * cannot name a filter that is not set.
 */
import { describe, expect, it } from 'vitest';
import { activeFilterGroupCount, activeFilterLabels, emptyStateAdvice } from '../activeFilterCount';

describe('activeFilterLabels', () => {
  it('names a minimum salary when a floor is set', () => {
    expect(activeFilterLabels({ salaryMin: 50000 })).toEqual(['minimum salary']);
    expect(activeFilterLabels({ salaryMin: '50000' })).toEqual(['minimum salary']);
  });

  it('does not name a filter that is not set', () => {
    expect(activeFilterLabels({})).toEqual([]);
    expect(activeFilterLabels({ salaryMin: '', level: 'all', workModel: 'All' })).toEqual([]);
  });

  it('agrees with the count for every group', () => {
    const cases = [
      {},
      { salaryMin: 50000 },
      { workModel: 'remote' },
      { workModel: 'remote', level: 'senior', salaryMin: 90000 },
      { datePosted: '7d', jobType: 'internship' },
      { excludedTitles: ['manager'] },
      { requiredYears: { mode: 'inherit' } },
      { requiredYears: { mode: 'manual' } },
      { hidden: true },
    ];
    for (const values of cases) {
      expect(activeFilterLabels(values, { yearsOn: true })).toHaveLength(
        activeFilterGroupCount(values, { yearsOn: true }),
      );
    }
  });
});

describe('emptyStateAdvice', () => {
  it('names salary alone when salary is the only narrowing filter', () => {
    const advice = emptyStateAdvice(activeFilterLabels({ salaryMin: 50000 }));
    expect(advice).toBe('Try adjusting your minimum salary filter to view more opportunities.');
    expect(advice).not.toContain('work model');
    expect(advice).not.toContain('level');
  });

  it('names the keyword and the salary together', () => {
    expect(emptyStateAdvice(['search keyword', ...activeFilterLabels({ salaryMin: 50000 })])).toBe(
      'Try adjusting your search keyword or minimum salary filters to view more opportunities.',
    );
  });

  it('lists three or more with commas and a final or', () => {
    expect(emptyStateAdvice(['search keyword', 'work model', 'minimum salary'])).toBe(
      'Try adjusting your search keyword, work model, or minimum salary filters to view more opportunities.',
    );
  });

  it('names the city the location filter was set to (17 Dec)', () => {
    // The chip says San Francisco; the empty advice said only "location", leaving the reader to work out which filter
    // emptied the list. The name belongs in the sentence.
    expect(
      emptyStateAdvice(['location', 'country'], { names: { location: 'San Francisco' } }),
    ).toBe('Try adjusting your location (San Francisco) or country filters to view more opportunities.');
  });

  it('leaves a group bare when no name is given for it', () => {
    expect(emptyStateAdvice(['location', 'country'], { names: { location: '  ' } })).toBe(
      'Try adjusting your location or country filters to view more opportunities.',
    );
    expect(emptyStateAdvice(['location', 'country'])).toBe(
      'Try adjusting your location or country filters to view more opportunities.',
    );
  });

  it('still says something true with no labels at all', () => {
    expect(emptyStateAdvice([])).toBe('Try adjusting your filters to view more opportunities.');
  });

  it('names a locked filter as narrowing, without offering it as something to adjust (23 Dec)', () => {
    // Live walk: a Free reader whose Country control is Pro-locked was told "Try adjusting your search keyword or
    // country filters" - advice that sends them to a chip that opens the paywall instead of the filter. The answer is
    // not to hide the filter: owner, 14 Dec, the empty state names every filter that is actually narrowing, salary
    // included. So a locked filter is named as the cause and not offered as a fix, and the sentence says why it does
    // not move from this bar. No plan name, no price, no upsell.
    expect(
      emptyStateAdvice(['search keyword', 'country'], { locked: ['country'] }),
    ).toBe('Try adjusting your search keyword to view more opportunities. country is narrowing this list too, and that filter is part of a paid plan.');
    // With nothing open left, the sentence still names the cause rather than going generic.
    expect(emptyStateAdvice(['country'], { locked: ['country'] })).toBe(
      'Try adjusting your filters to view more opportunities. country is narrowing this list too, and that filter is part of a paid plan.',
    );
  });

  it('names a saved preference apart, with where it changes (23 Dec)', () => {
    // A saved preference does narrow the feed, so it is not dropped - but clearing this page's filters does not clear
    // it, and Settings is where it changes.
    expect(emptyStateAdvice(['search keyword', 'country'], { saved: ['country'] })).toBe(
      'Try adjusting your search keyword to view more opportunities. Your country filter is set in your saved preferences; change it in Settings.',
    );
    expect(emptyStateAdvice(['country'], { saved: ['country'] })).toBe(
      'Your country filter is set in your saved preferences; change it in Settings to widen the list.',
    );
  });

  it('ignores empty labels', () => {
    expect(emptyStateAdvice(['', '  ', 'minimum salary'])).toBe(
      'Try adjusting your minimum salary filter to view more opportunities.',
    );
  });
});
