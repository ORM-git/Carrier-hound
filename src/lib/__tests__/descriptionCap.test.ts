import { describe, it, expect } from 'vitest';
import { cleanAndTruncateDescription } from '../../../scripts/utils/sanitizer';

// The description cap was 4,000 and the source sends more: a live greenhouse posting returned 8,004 characters of plain
// text and we stored exactly 4,000 of them (measured 2026-12-12). The half that was lost is the tail, which is where the
// requirements section - and therefore the skills - sits. The cap is now 8,000 and these tests pin both halves of that
// behaviour: the tail survives, and the ellipsis/trim behaviour is unchanged.

const FILLER = 'Our team builds software that people rely on every day. '.repeat(120); // ~6,240 chars
const POSTING = `${FILLER}<h2>Requirements</h2><ul><li>8+ years of backend engineering</li><li>Kubernetes and Terraform</li></ul>`;

describe('cleanAndTruncateDescription cap', () => {
  it('keeps the requirements section that used to be cut off', () => {
    const out = cleanAndTruncateDescription(POSTING);
    expect(out).toBeTruthy();
    expect(out!.length).toBeGreaterThan(4_000);
    expect(out!.length).toBeLessThanOrEqual(8_000);
    expect(out).toContain('Requirements');
    expect(out).toContain('Kubernetes and Terraform');
  });

  it('still caps at 8,000 with the ellipsis, not a silent cut', () => {
    const out = cleanAndTruncateDescription('word '.repeat(4_000));
    expect(out!.length).toBeLessThanOrEqual(8_000);
    expect(out!.endsWith('...')).toBe(true);
  });

  it('keeps the trim behaviour that produces a shorter tail when the cut lands on a space', () => {
    // 7,996 characters then a space: the cut at maxChars-3 lands on that space, trim eats it, so the stored length is
    // 7,999 rather than 8,000. This is the same behaviour that produced the 3,999 rows under the old cap.
    const out = cleanAndTruncateDescription('a'.repeat(7_996) + ' ' + 'b'.repeat(2_000));
    expect(out!.length).toBe(7_999);
    expect(out!.endsWith('...')).toBe(true);
  });

  it('leaves short descriptions untouched', () => {
    expect(cleanAndTruncateDescription('Short posting.')).toBe('Short posting.');
    expect(cleanAndTruncateDescription('')).toBeNull();
    expect(cleanAndTruncateDescription(null)).toBeNull();
  });

  it('honours an explicit shorter cap for snippet-only sources', () => {
    const out = cleanAndTruncateDescription('x '.repeat(2_000), 1_500);
    expect(out!.length).toBeLessThanOrEqual(1_500);
  });
});
