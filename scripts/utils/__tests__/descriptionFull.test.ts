import { describe, it, expect } from 'vitest';
import {
  cleanAndTruncateDescription,
  cleanDescriptionForExtraction,
  DESCRIPTION_STORED_MAX_CHARS,
} from '../sanitizer';

/**
 * The cell for "move the cap, do not raise it": the stored body stays bounded at 4,000 characters, while the
 * text the score's inputs are derived from keeps the tail - where the qualifications block lives.
 *
 * Measured 22 Dec 2026 on 37 live postings at the stored cap: full text p50 3,846, p90 9,761, max 29,429, and
 * 8-18% of them name a technology only past character 4,000.
 */
const filler = 'We offer a competitive package, a friendly team and a calm office. '.repeat(90); // ~5.8k chars

const posting = `<div><h2>About us</h2><p>${filler}</p>
  <h2>Requirements</h2><p>You will work with <strong>Kubernetes</strong> and Terraform every day.</p></div>`;

describe('description storage vs extraction length', () => {
  it('keeps the stored body at the cap and the requirement in the extraction text', () => {
    const stored = cleanAndTruncateDescription(posting, DESCRIPTION_STORED_MAX_CHARS);
    const full = cleanDescriptionForExtraction(posting);

    expect(stored).toBeTruthy();
    expect(full).toBeTruthy();
    // what we store
    expect(stored!.length).toBeLessThanOrEqual(DESCRIPTION_STORED_MAX_CHARS);
    expect(stored).not.toContain('Kubernetes');
    // what extraction reads
    expect(full!.length).toBeGreaterThan(DESCRIPTION_STORED_MAX_CHARS);
    expect(full).toContain('Kubernetes');
    expect(full).toContain('Terraform');
  });

  it('is the same text when the posting is shorter than the cap', () => {
    const short = '<p>We need <strong>Python</strong> and SQL.</p>';
    expect(cleanDescriptionForExtraction(short)).toBe(cleanAndTruncateDescription(short, DESCRIPTION_STORED_MAX_CHARS));
  });

  it('returns null for empty input and never cuts a surrogate pair', () => {
    expect(cleanDescriptionForExtraction('')).toBeNull();
    expect(cleanDescriptionForExtraction(null)).toBeNull();
    const emoji = '🚀'.repeat(12000); // 24k UTF-16 units, well past the extraction cap
    const out = cleanDescriptionForExtraction(emoji)!;
    expect(out.length).toBeLessThanOrEqual(20000);
    // the cut must not leave half a pair behind: the text never ends on a high surrogate
    expect(/[\uD800-\uDBFF]$/.test(out)).toBe(false);
  });
});
