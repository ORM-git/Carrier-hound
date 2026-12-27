/**
 * A minimal, inert pair for stripHtmlAndExecutableMarkup: markup that must go, and text that must stay.
 *
 * The pair is the point. The markup case's exact expected output catches both wrong implementations: a no-op returns the
 * fixture unchanged, and a wholesale deletion loses the inner text the output must keep. The benign case catches a
 * stripper that mangles text it should leave alone. Asserting both in one file fails either wrong implementation.
 *
 * The fixtures are inert strings typed into this file. Nothing here is a payload, an exploit reproduction or anything
 * that would run: no event handlers, no URI schemes, no scripts. The suite that already covers those is cov_xss.test.ts,
 * and this file does not repeat it.
 *
 * Every expectation was taken by running the function. The stripper is unchanged.
 */
import { describe, expect, it } from 'vitest';
import { stripHtmlAndExecutableMarkup } from '../security/xss';

/** Markup that is not allowed in a plain-text field, with inert content between the tags. */
const MARKUP_FIXTURE = '<div class="note">Bench keeper</div>';

/** Plain text with nothing to strip. */
const BENIGN_FIXTURE = 'Plain text, nothing to strip.';

describe('stripHtmlAndExecutableMarkup on an inert pair', () => {
  it('removes the markup and keeps the text between the tags', () => {
    const out = stripHtmlAndExecutableMarkup(MARKUP_FIXTURE);
    expect(out).toBe('Bench keeper');
    // Named separately, so the case fails for the right reason: no tag characters and no tag name survive.
    expect(out).not.toContain('<');
    expect(out).not.toContain('>');
    expect(out).not.toContain('div');
  });

  it('leaves benign text exactly as it was', () => {
    expect(stripHtmlAndExecutableMarkup(BENIGN_FIXTURE)).toBe(BENIGN_FIXTURE);
  });

  it('keeps comparison signs, which are not markup', () => {
    // The strengthening case: a stripper that deletes anything between "<" and ">" would eat " 7 and 9 " here.
    expect(stripHtmlAndExecutableMarkup('5 < 7 and 9 > 4')).toBe('5 < 7 and 9 > 4');
  });

  it('removes inline tags and keeps the sentence around them', () => {
    expect(stripHtmlAndExecutableMarkup('Use <span>gloves</span>, then <span>tidy</span>.')).toBe(
      'Use gloves, then tidy.'
    );
  });
});
