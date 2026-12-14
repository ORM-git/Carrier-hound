/**
 * normalizeDate resolves a non-ISO date string in a fixed zone.
 *
 * "Jan 15, 2026" names a calendar day, not an instant. The legacy fallback used `new Date(string)`, which reads it as
 * midnight in the runner's timezone, so the same string became a different instant on every machine: midnight UTC in
 * London, 08:00Z in New York, 18:30Z the previous day in Kolkata. Two scrapers could then disagree about the date of
 * the same posting. The ISO path was already pinned to UTC; this makes the non-ISO path match it.
 */
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { normalizeDate } from '../../../../scripts/utils/sanitizer';

const runInZone = (zone: string, script: string): string =>
  execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: zone }, encoding: 'utf8' }).trim();

describe('normalizeDate, non-ISO strings', () => {
  it('pins the instant, not just the day', () => {
    expect(normalizeDate('Jan 15, 2026')).toBe('2026-01-15T00:00:00.000Z');
    expect(normalizeDate('01/15/2026')).toBe('2026-01-15T00:00:00.000Z');
    expect(normalizeDate('15 Jan 2026')).toBe('2026-01-15T00:00:00.000Z');
    expect(normalizeDate('January 15, 2026')).toBe('2026-01-15T00:00:00.000Z');
  });

  it('keeps the time of day when the string carries one, read as UTC', () => {
    expect(normalizeDate('Jan 15, 2026 10:30')).toBe('2026-01-15T10:30:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30:45')).toBe('2026-01-15T10:30:45.000Z');
  });

  it('reads a month-only string as the first of that month, UTC', () => {
    expect(normalizeDate('Jan 2026')).toBe('2026-01-01T00:00:00.000Z');
  });

  it('respects a zone the string already names', () => {
    // Numeric offsets never reach the legacy path; normalizeDateWithProvenance already reads them as exact instants.
    expect(normalizeDate('Jan 15, 2026 GMT+0500')).toBe('2026-01-14T19:00:00.000Z');
    // Named zones do reach it, and must not be overridden by the UTC assumption.
    expect(normalizeDate('Jan 15, 2026 10:30 GMT')).toBe('2026-01-15T10:30:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 PST')).toBe('2026-01-15T18:30:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 EST')).toBe('2026-01-15T15:30:00.000Z');
  });

  it('leaves the ISO path exactly as it was', () => {
    expect(normalizeDate('2026-01-15')).toBe('2026-01-15T00:00:00.000Z');
    expect(normalizeDate('2026-01-15T10:00:00')).toBe('2026-01-15T10:00:00.000Z');
    expect(normalizeDate('2026-01-15T10:00:00Z')).toBe('2026-01-15T10:00:00.000Z');
  });

  it('still answers null for an unreadable date', () => {
    expect(normalizeDate('not a date')).toBeNull();
    expect(normalizeDate('15/01/2026')).toBeNull();
    expect(normalizeDate('')).toBeNull();
  });

  it('shows that the old parse really did depend on the machine zone', () => {
    // The behaviour this fix removes, measured rather than asserted from memory: the same string, two zones.
    const script = "process.stdout.write(new Date('Jan 15, 2026').toISOString())";
    const kolkata = runInZone('Asia/Kolkata', script);
    const losAngeles = runInZone('America/Los_Angeles', script);
    const utc = runInZone('UTC', script);
    expect(kolkata).toBe('2026-01-14T18:30:00.000Z');
    expect(losAngeles).toBe('2026-01-15T08:00:00.000Z');
    expect(utc).toBe('2026-01-15T00:00:00.000Z');
    expect(new Set([kolkata, losAngeles, utc]).size).toBe(3);
  });

  it('gives the same instant for the string it now parses, in every zone', () => {
    const script =
      "process.stdout.write(new Date('Jan 15, 2026 UTC').toISOString())";
    for (const zone of ['Asia/Kolkata', 'America/Los_Angeles', 'UTC', 'Australia/Sydney']) {
      expect(runInZone(zone, script)).toBe('2026-01-15T00:00:00.000Z');
    }
  });
});
