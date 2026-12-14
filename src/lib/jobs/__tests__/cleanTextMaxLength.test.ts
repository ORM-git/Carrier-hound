/**
 * cleanText's maxLength is a real cap.
 *
 * Before this it sliced to maxLength and then appended "...", so maxLength 5 returned 8 characters, and maxLength 0
 * was falsy, which meant "no limit at all". Neither is what a caller passing a column width expects.
 *
 * Checked before changing the meaning of 0: no call site passes a maxLength anywhere in src, scripts, workers or
 * tests (111 cleanText call sites, all single-argument), so nothing relied on either old behaviour.
 */
import { describe, expect, it } from 'vitest';
import { cleanText } from '../../../../scripts/utils/sanitizer';

describe('cleanText maxLength', () => {
  it('leaves the text alone when no limit is passed', () => {
    expect(cleanText('  hi  ')).toBe('hi');
    expect(cleanText('a much longer string that nobody asked to shorten')).toBe(
      'a much longer string that nobody asked to shorten',
    );
  });

  it('never returns more characters than maxLength, ellipsis included', () => {
    const inputs = ['abcdefghij', 'a b c d e f g h', 'short', '  padded text here  ', 'x'];
    for (const input of inputs) {
      for (let maxLength = 1; maxLength <= 12; maxLength++) {
        expect(cleanText(input, maxLength).length).toBeLessThanOrEqual(maxLength);
      }
    }
  });

  it('uses an ellipsis when there is room for one', () => {
    expect(cleanText('abcdefghij', 5)).toBe('ab...');
    expect(cleanText('abcdefghij', 4)).toBe('a...');
    expect(cleanText('abcdefghij', 10)).toBe('abcdefghij');
  });

  it('drops the ellipsis when maxLength cannot hold it', () => {
    expect(cleanText('abcdefghij', 3)).toBe('abc');
    expect(cleanText('abcdefghij', 1)).toBe('a');
  });

  it('trims before measuring', () => {
    expect(cleanText('   abcdefghij   ', 5)).toBe('ab...');
    expect(cleanText('   abc   ', 3)).toBe('abc');
  });

  it('treats 0 as a real zero, not as unlimited', () => {
    expect(cleanText('abcdefghij', 0)).toBe('');
    expect(cleanText('', 0)).toBe('');
  });

  it('treats a length that cannot exist as empty', () => {
    expect(cleanText('abcdefghij', -5)).toBe('');
    expect(cleanText('abcdefghij', Number.NaN)).toBe('');
  });

  it('keeps the empty-input answer', () => {
    expect(cleanText(null, 5)).toBe('');
    expect(cleanText(undefined, 5)).toBe('');
    expect(cleanText('   ', 5)).toBe('');
  });
});
