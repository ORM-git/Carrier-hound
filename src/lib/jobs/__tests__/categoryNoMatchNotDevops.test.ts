/**
 * The one rule this file pins: text that matches no category must not land in devops.
 *
 * Every title below is invented and new to this file; none is reused from another suite or from an earlier package of
 * ours. None carries a discipline word, a technical role word or an IT object, so the classifier has nothing to match.
 *
 * Each row asserts only what the clearance names: the result is not 'devops'. The value actually returned is recorded as
 * a comment beside the row, as an observation rather than a contract.
 *
 * Every expectation was taken by running detectCategory, and the file says nothing about the classifier beyond what
 * these fixtures show.
 */
import { describe, expect, it } from 'vitest';
import { detectCategory } from '../../../../scripts/utils/sanitizer';

describe('detectCategory on invented titles that match no category', () => {
  it.each([
    'Nettle Sorter', // observed: other
    'Cistern Scrubber', // observed: other
    'Peg Polisher', // observed: other
    'Spindle Winder', // observed: other
    'Bramble Cutter', // observed: other
    'Marlpit Operator', // observed: other
    'Glimmerfinch Technician', // observed: other
    'Wickentree Apprentice', // observed: other
    'Bellows Mender', // observed: other
    'Barrel Chalker', // observed: other
  ])('%s is not devops', (title) => {
    expect(detectCategory(title)).not.toBe('devops');
  });
});
