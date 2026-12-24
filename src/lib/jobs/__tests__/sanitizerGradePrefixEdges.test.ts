/**
 * The edges of stripSuccessFactorsGradePrefix that successfactorsGradePrefix.test.ts does not pin.
 *
 * That sibling suite already covers board scoping and the product-code case (a grade-shaped prefix in front of a word
 * that is not a role stays in the title). This file covers what is left: which sourceType values strip at all, the
 * shape of the prefix itself, and the word after it, which is the actual guard.
 *
 * Every fixture here was invented for this file. None of it comes from a real posting, a board export or an existing
 * test file, so nothing here reproduces anyone's data.
 *
 * Every assertion was taken by running the function. Nothing here needs a product change.
 */
import { describe, expect, it } from 'vitest';
import { stripSuccessFactorsGradePrefix } from '../../../../scripts/utils/sanitizer';

/** Invented title: a grade, then a role word, then a department nobody advertises. */
const INVENTED_TITLE = 'P4 Coordinator of Fictional Freight';

describe('stripSuccessFactorsGradePrefix source type', () => {
  it('strips when no source type is given, or when it is empty', () => {
    // The guard only refuses a source type that names a different board. Omitted and empty both fall through to the
    // strip, which is what a caller that knows the board by other means relies on.
    expect(stripSuccessFactorsGradePrefix(INVENTED_TITLE)).toBe('Coordinator of Fictional Freight');
    expect(stripSuccessFactorsGradePrefix(INVENTED_TITLE, null)).toBe('Coordinator of Fictional Freight');
    expect(stripSuccessFactorsGradePrefix(INVENTED_TITLE, '')).toBe('Coordinator of Fictional Freight');
  });

  it('matches the source type exactly, so a differently cased label does not strip', () => {
    // Pinned as it is. The only call site (scripts/adapters/successfactors.ts) passes the lowercase literal, so this
    // is latent rather than live; a caller that passed a display name would silently keep the grade.
    expect(stripSuccessFactorsGradePrefix(INVENTED_TITLE, 'SuccessFactors')).toBe(INVENTED_TITLE);
    expect(stripSuccessFactorsGradePrefix(INVENTED_TITLE, 'SUCCESSFACTORS')).toBe(INVENTED_TITLE);
    expect(stripSuccessFactorsGradePrefix(INVENTED_TITLE, 'successfactors')).toBe('Coordinator of Fictional Freight');
  });
});

describe('stripSuccessFactorsGradePrefix prefix shape', () => {
  it('reads the grade letter and the digits case-insensitively and at any width', () => {
    expect(stripSuccessFactorsGradePrefix('p3 assistant loomwright - night shift', 'successfactors')).toBe(
      'assistant loomwright - night shift'
    );
    expect(stripSuccessFactorsGradePrefix('P12 Architect of Fictional Systems', 'successfactors')).toBe(
      'Architect of Fictional Systems'
    );
    expect(stripSuccessFactorsGradePrefix('P0 Intern Loom Operator', 'successfactors')).toBe('Intern Loom Operator');
  });

  it('trims around the title before matching', () => {
    expect(stripSuccessFactorsGradePrefix('  P3 Assistant Loomwright  ', 'successfactors')).toBe('Assistant Loomwright');
  });

  it('eats the run of spaces between the grade and the title, and leaves the title spacing alone', () => {
    expect(stripSuccessFactorsGradePrefix('P3  Assistant  Loomwright', 'successfactors')).toBe('Assistant  Loomwright');
  });

  it('needs whitespace after the grade, so a word that merely starts with it is not a grade', () => {
    expect(stripSuccessFactorsGradePrefix('P3Assistant', 'successfactors')).toBe('P3Assistant');
  });

  it('leaves a grade with no title after it alone', () => {
    expect(stripSuccessFactorsGradePrefix('P3', 'successfactors')).toBe('P3');
    expect(stripSuccessFactorsGradePrefix('P3 ', 'successfactors')).toBe('P3');
  });

  it('returns an empty string for missing input', () => {
    expect(stripSuccessFactorsGradePrefix(undefined, 'successfactors')).toBe('');
    expect(stripSuccessFactorsGradePrefix(null, 'successfactors')).toBe('');
  });
});

describe('stripSuccessFactorsGradePrefix next word', () => {
  it('strips when the word after the grade is a role or a qualifier', () => {
    expect(stripSuccessFactorsGradePrefix('P3 Associate', 'successfactors')).toBe('Associate');
    expect(stripSuccessFactorsGradePrefix('P5 Principal Loomwright', 'successfactors')).toBe('Principal Loomwright');
  });

  it('leaves a title alone when the word after the grade is neither', () => {
    // The word after the prefix is the guard, not the prefix itself: a band in front of an unknown word is more
    // likely part of the title than a payroll grade.
    expect(stripSuccessFactorsGradePrefix('P9 Loom Wrangler', 'successfactors')).toBe('P9 Loom Wrangler');
  });

  it('leaves a title alone when a separator sits between the grade and the role', () => {
    // A dash is the first word after the grade, so nothing is stripped. Pinned as it is.
    expect(stripSuccessFactorsGradePrefix('P3 - Assistant Loomwright', 'successfactors')).toBe(
      'P3 - Assistant Loomwright'
    );
  });
});
