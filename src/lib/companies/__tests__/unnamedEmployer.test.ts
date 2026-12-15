import { describe, expect, it } from 'vitest';
import { isPlaceholderEmployerName, isUnnamedEmployerName } from '../unnamedEmployer';

// The names that were actually in the corpus on 15 Dec 2026, and the real employers that look like them.
describe('isUnnamedEmployerName', () => {
  it('catches the stealth and confidential names that are legitimately unnamed', () => {
    expect(isUnnamedEmployerName('Stealth Startup')).toBe(true);
    expect(isUnnamedEmployerName('Stealthrocketrystartup')).toBe(true);
    expect(isUnnamedEmployerName('Stealth Indian Startup')).toBe(true);
    expect(isUnnamedEmployerName('Stealth Brain')).toBe(true);
    expect(isUnnamedEmployerName('Confidential')).toBe(true);
    expect(isUnnamedEmployerName('Undisclosed')).toBe(true);
  });

  it('catches tenant placeholders', () => {
    expect(isUnnamedEmployerName('DO NOT USE')).toBe(true);
    expect(isUnnamedEmployerName('DO NOT USE Default')).toBe(true);
    expect(isUnnamedEmployerName('Emp 1')).toBe(true);
    expect(isUnnamedEmployerName('Emp 42')).toBe(true);
    expect(isUnnamedEmployerName('Test')).toBe(true);
    expect(isUnnamedEmployerName('N/A')).toBe(true);
    expect(isUnnamedEmployerName('Various')).toBe(true);
    expect(isUnnamedEmployerName('Talent Pool')).toBe(true);
    expect(isUnnamedEmployerName('General Application')).toBe(true);
  });

  it('leaves real employers alone, including the ones that merely contain a pattern word', () => {
    expect(isUnnamedEmployerName('TestPros')).toBe(false);
    expect(isUnnamedEmployerName('Testlio')).toBe(false);
    expect(isUnnamedEmployerName('TestYantra Software Solutions')).toBe(false);
    expect(isUnnamedEmployerName('Any Lab Test Now')).toBe(false);
    expect(isUnnamedEmployerName('Coupang Internal')).toBe(false);
    expect(isUnnamedEmployerName('LILT (Production)')).toBe(false);
    expect(isUnnamedEmployerName('Coupang')).toBe(false);
    expect(isUnnamedEmployerName('')).toBe(false);
    expect(isUnnamedEmployerName(null)).toBe(false);
    expect(isUnnamedEmployerName(undefined)).toBe(false);
  });
});

describe('isPlaceholderEmployerName', () => {
  it('is the garbage subset only - a stealth employer keeps its job', () => {
    expect(isPlaceholderEmployerName('DO NOT USE Default')).toBe(true);
    expect(isPlaceholderEmployerName('Emp 1')).toBe(true);
    expect(isPlaceholderEmployerName('Test')).toBe(true);
    expect(isPlaceholderEmployerName('Stealth Startup')).toBe(false);
    expect(isPlaceholderEmployerName('Confidential')).toBe(false);
    expect(isPlaceholderEmployerName('Coupang')).toBe(false);
  });
});
