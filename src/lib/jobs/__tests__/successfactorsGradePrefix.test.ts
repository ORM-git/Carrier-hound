import { describe, expect, it } from 'vitest';
import { stripSuccessFactorsGradePrefix } from '../../../../scripts/utils/sanitizer';

// The four cases the owner named, plus the double-prefix row that actually exists on the PayU board.
describe('stripSuccessFactorsGradePrefix', () => {
  it('strips the grade from the PayU titles', () => {
    expect(stripSuccessFactorsGradePrefix('P2 Associate Manager - Partnership - SMB Lending', 'successfactors'))
      .toBe('Associate Manager - Partnership - SMB Lending');
    expect(stripSuccessFactorsGradePrefix('P4 Key Account Manager - Sales', 'successfactors'))
      .toBe('Key Account Manager - Sales');
    expect(stripSuccessFactorsGradePrefix('P5 Senior Key Account Manager - Partnerships', 'successfactors'))
      .toBe('Senior Key Account Manager - Partnerships');
    expect(stripSuccessFactorsGradePrefix('P3 Assistant Manager - Sales', 'successfactors'))
      .toBe('Assistant Manager - Sales');
  });

  it('leaves a product code alone, because EPPM is not a role', () => {
    expect(stripSuccessFactorsGradePrefix('P6 EPPM Developer', 'successfactors')).toBe('P6 EPPM Developer');
  });

  it('does not touch another board, where the same letters mean something else', () => {
    expect(stripSuccessFactorsGradePrefix('P2 Mechanic', 'bamboohr')).toBe('P2 Mechanic');
    expect(stripSuccessFactorsGradePrefix('P6 EPPM Developer', 'smartrecruiters')).toBe('P6 EPPM Developer');
  });

  it('leaves a title with no grade prefix unchanged', () => {
    expect(stripSuccessFactorsGradePrefix('P3 - P3 Video Editor & Visualizer', 'successfactors'))
      .toBe('P3 - P3 Video Editor & Visualizer');
    expect(stripSuccessFactorsGradePrefix('Senior Software Engineer', 'successfactors')).toBe('Senior Software Engineer');
    expect(stripSuccessFactorsGradePrefix('', 'successfactors')).toBe('');
    expect(stripSuccessFactorsGradePrefix(null, 'successfactors')).toBe('');
  });
});
