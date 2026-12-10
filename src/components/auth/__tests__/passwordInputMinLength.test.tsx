// @vitest-environment jsdom
import React from 'react';
import {afterEach, describe, expect, it} from 'vitest';
import {cleanup, render, screen} from '@testing-library/react';
import PasswordInput from '@/components/auth/PasswordInput';
import {MIN_PASSWORD_LENGTH, validateNewPassword} from '@/lib/auth/passwordAuth';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

afterEach(cleanup);

// Bug 23: the signup password field said "8+ characters" in its own label but carried no
// minlength, so the browser accepted a 3-character password and only the server refused it.
describe('signup password field enforces the rule its label states', () => {
  it('forwards minLength to the sheet-variant input', () => {
    render(<PasswordInput id="p" value="" onChange={() => {}} autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} variant="sheet" />);
    const input = document.getElementById('p') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.minLength).toBe(MIN_PASSWORD_LENGTH);
    expect(input.getAttribute('minlength')).toBe(String(MIN_PASSWORD_LENGTH));
  });

  it('forwards minLength to the default-variant input', () => {
    render(<PasswordInput id="q" value="" onChange={() => {}} autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} />);
    const input = document.getElementById('q') as HTMLInputElement;
    expect(input.minLength).toBe(MIN_PASSWORD_LENGTH);
  });

  it('the signup page passes the same number the placeholder promises', () => {
    const page = readFileSync(resolve(__dirname, '../../../app/signup/page.tsx'), 'utf8');
    // The field must carry the constraint, not just the copy.
    expect(page).toContain('minLength={MIN_PASSWORD_LENGTH}');
    // The copy is derived from the constant, so the two cannot drift.
    expect(page).toContain('Password (${MIN_PASSWORD_LENGTH}+ characters)');
    // And the constant is what the server-side rule uses.
    expect(MIN_PASSWORD_LENGTH).toBe(8);
    expect(validateNewPassword('abc')).not.toBeNull();
    expect(validateNewPassword('abcdefgh')).toBeNull();
  });

  it('the reset-password page carries the same rule, from the same constant', () => {
    // Same label, same omission before this fix: the reset form said "8+ characters" and enforced nothing.
    const page = readFileSync(resolve(__dirname, '../../../app/auth/reset-password/page.tsx'), 'utf8');
    expect(page).toContain('minLength={MIN_PASSWORD_LENGTH}');
    expect(page).toContain('New password (${MIN_PASSWORD_LENGTH}+ characters)');
    expect(page).toContain('import { validateNewPassword, friendlyAuthError, MIN_PASSWORD_LENGTH }');
  });

  it('the sign-in field keeps no length rule, because an existing password may predate it', () => {
    const page = readFileSync(resolve(__dirname, '../../../app/login/page.tsx'), 'utf8');
    expect(page).not.toContain('minLength=');
    expect(page).toContain('autoComplete="current-password"');
  });
});
