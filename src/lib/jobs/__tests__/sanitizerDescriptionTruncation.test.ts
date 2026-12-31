/**
 * The description caps and the surrogate-pair truncation guard in scripts/utils/sanitizer.ts.
 *
 * Why this file exists: the guard and the extraction path were exercised only by two unregistered tsx scripts
 * (scripts/test-description-truncation.ts and scripts/test-description-extraction.ts), which vitest does not run and
 * nothing schedules. A regression there is invisible to `npm run test:unit` and surfaces as a lost ingestion batch
 * instead: the incident those scripts record lost rows because a cut landed inside a two-code-unit character,
 * JSON.stringify escaped the lone half as \udXXX, and the database refused the whole request body.
 *
 * Every fixture here was invented for this file. The long bodies are a repeated invented sentence, the tool names are
 * invented words, and the short bodies are runs of letters: nothing comes from a real posting, a board export or an
 * existing test file.
 *
 * Every assertion below was taken by running the function. The last block held three residual defects as skipped tests
 * until 31 Dec 2026, when they were fixed and asserted.
 */
import { describe, expect, it } from 'vitest';
import {
  cleanAndTruncateDescription,
  cleanDescriptionForExtraction,
  DESCRIPTION_EXTRACT_MAX_CHARS,
  DESCRIPTION_STORE_CHARS,
} from '../../../../scripts/utils/sanitizer';

/** A lone surrogate anywhere in the string is the shape the database refuses in a JSON body. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Two UTF-16 code units, so it can straddle a cut and be split down the middle. */
const TARGET = '\u{1F3AF}';

/** Invented body text, and invented tool names, so no fixture here reproduces anyone's posting. */
const FILLER = 'A calm workshop, a shared kettle and a tidy parts bench come with the role. ';
const TOOL_ONE = 'Cinderpipe';
const TOOL_TWO = 'Quartzloom';

/** A body whose two-code-unit character starts at `offset`, with filler on both sides of the cut. */
function bodyWithTargetAt(offset: number): string {
  return 'a'.repeat(offset) + TARGET + 'b'.repeat(200);
}

/** The write path's own check: escape the body the way the row is sent, then read it back. */
function survivesJsonRoundTrip(text: string): boolean {
  return JSON.parse(JSON.stringify({ description_text: text })).description_text === text;
}

describe('description caps', () => {
  it('pins both caps, and that extraction reads more than storage keeps', () => {
    // Both are pinned because the implementation records them as deliberate: 16,000 as the storage bound measured on
    // live postings, and 20,000 as the larger read bound, so the invariant stays "extraction reads more than we store".
    expect(DESCRIPTION_STORE_CHARS).toBe(16000);
    expect(DESCRIPTION_EXTRACT_MAX_CHARS).toBe(20000);
    expect(DESCRIPTION_EXTRACT_MAX_CHARS).toBeGreaterThan(DESCRIPTION_STORE_CHARS);
  });

  it('leaves a body of exactly the stored cap whole, with no truncation marker', () => {
    const exact = 'x'.repeat(DESCRIPTION_STORE_CHARS);
    const out = cleanAndTruncateDescription(exact);
    expect(out).toBe(exact);
    expect(out).not.toContain('...');
  });

  it('cuts a body one character past the cap down to the cap, marker included', () => {
    const out = cleanAndTruncateDescription('x'.repeat(DESCRIPTION_STORE_CHARS + 1)) as string;
    expect(out).toHaveLength(DESCRIPTION_STORE_CHARS);
    expect(out.endsWith('...')).toBe(true);
  });

  it('does not cut a 9,000-character body, which the old 4,000 cap did cut', () => {
    const body = 'x'.repeat(9000);
    const out = cleanAndTruncateDescription(body);
    expect(out).toBe(body);
    expect(out).toHaveLength(9000);
  });
});

describe('surrogate-pair truncation guard', () => {
  it('keeps a cut inside a two-code-unit character on a code-point boundary', () => {
    // The shape that failed: the character starts four units before the cap, so the cut at cap-3 lands between its
    // two halves.
    const out = cleanAndTruncateDescription(bodyWithTargetAt(DESCRIPTION_STORE_CHARS - 4)) as string;
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(survivesJsonRoundTrip(out)).toBe(true);
    expect(out.length).toBeLessThanOrEqual(DESCRIPTION_STORE_CHARS);
    // A description one code unit shorter than the cap is not a loss; a batch that cannot be written at all is.
    expect(out.length).toBeGreaterThanOrEqual(DESCRIPTION_STORE_CHARS - 1);
    expect(out.endsWith('...')).toBe(true);
  });

  it('holds at every cut position around the cap, not only the one that failed', () => {
    // A version that happens to handle cap-4 passes the case above by luck. Walking the character across the whole
    // boundary window is what makes the rule the boundary.
    for (let offset = DESCRIPTION_STORE_CHARS - 10; offset <= DESCRIPTION_STORE_CHARS + 2; offset++) {
      const out = cleanAndTruncateDescription(bodyWithTargetAt(offset)) as string;
      expect(LONE_SURROGATE.test(out), `cut with the character at ${offset}`).toBe(false);
      expect(out.length, `length with the character at ${offset}`).toBeLessThanOrEqual(DESCRIPTION_STORE_CHARS);
      expect(survivesJsonRoundTrip(out), `round trip with the character at ${offset}`).toBe(true);
    }
  });

  it('does not hand on half a pair that the source already carried', () => {
    // Half a pair at the source is not ours to fix, but it is ours not to pass on: the belt-and-braces step drops a
    // trailing high surrogate after the cut.
    const out = cleanAndTruncateDescription('a'.repeat(DESCRIPTION_STORE_CHARS - 4) + '\uD83C' + 'b'.repeat(50));
    expect(out).not.toBeNull();
    expect(LONE_SURROGATE.test(out as string)).toBe(false);
  });
});

describe('cleanDescriptionForExtraction', () => {
  it('refuses every empty input, exactly as the stored path does', () => {
    expect(cleanDescriptionForExtraction(null)).toBeNull();
    expect(cleanDescriptionForExtraction(undefined)).toBeNull();
    expect(cleanDescriptionForExtraction('')).toBeNull();
    expect(cleanDescriptionForExtraction('   ')).toBeNull();
  });

  it('returns a short posting as the same text the stored path returns', () => {
    // The extraction body is carried alongside the stored one for every row, so a short posting must not look
    // different to the derivation than it did before.
    const short = `<p>We need <strong>${TOOL_ONE}</strong> and ${TOOL_TWO}.</p>`;
    expect(cleanDescriptionForExtraction(short)).toBe(`We need ${TOOL_ONE} and ${TOOL_TWO}.`);
    expect(cleanDescriptionForExtraction(short)).toBe(cleanAndTruncateDescription(short, DESCRIPTION_STORE_CHARS));
  });

  it('reaches a requirement past the storage cap that the stored body cannot carry', () => {
    // The point of the pair: what is stored is cut, what the parser reads is not. The invented body cleans to about
    // 18,300 characters, past the 16,000 store cap and inside the 20,000 read bound.
    const posting = `<div><h2>About us</h2><p>${FILLER.repeat(240)}</p><h2>Requirements</h2><p>You will work with <strong>${TOOL_ONE}</strong> and ${TOOL_TWO} every day.</p></div>`;
    const stored = cleanAndTruncateDescription(posting, DESCRIPTION_STORE_CHARS) as string;
    const full = cleanDescriptionForExtraction(posting) as string;

    expect(stored.length).toBeLessThanOrEqual(DESCRIPTION_STORE_CHARS);
    expect(stored).not.toContain(TOOL_ONE);
    expect(full.length).toBeGreaterThan(DESCRIPTION_STORE_CHARS);
    expect(full).toContain(TOOL_ONE);
    expect(full).toContain(TOOL_TWO);
  });

  it('stops at its own bound, marker included', () => {
    const out = cleanDescriptionForExtraction('x'.repeat(DESCRIPTION_EXTRACT_MAX_CHARS + 5000)) as string;
    expect(out).toHaveLength(DESCRIPTION_EXTRACT_MAX_CHARS);
    expect(out.endsWith('...')).toBe(true);
  });

  it('holds the boundary at every cut position near its bound', () => {
    // A larger bound must not reintroduce at its own edge the lone surrogate the store path was fixed for.
    for (let offset = DESCRIPTION_EXTRACT_MAX_CHARS - 10; offset <= DESCRIPTION_EXTRACT_MAX_CHARS + 2; offset++) {
      const out = cleanDescriptionForExtraction(bodyWithTargetAt(offset)) as string;
      expect(LONE_SURROGATE.test(out), `cut with the character at ${offset}`).toBe(false);
      expect(out.length, `length with the character at ${offset}`).toBeLessThanOrEqual(DESCRIPTION_EXTRACT_MAX_CHARS);
    }
  });

  it('does not hand on half a pair that the source already carried', () => {
    const out = cleanDescriptionForExtraction(
      'a'.repeat(DESCRIPTION_EXTRACT_MAX_CHARS - 4) + '\uD83C' + 'b'.repeat(50)
    );
    expect(LONE_SURROGATE.test(out as string)).toBe(false);
  });

  it('honours a custom maxChars', () => {
    const out = cleanDescriptionForExtraction('x'.repeat(300), 100) as string;
    expect(out).toHaveLength(100);
    expect(out.endsWith('...')).toBe(true);
    expect(cleanDescriptionForExtraction('short body', 100)).toBe('short body');
  });

  it('strips script blocks the same way the stored path does', () => {
    expect(cleanDescriptionForExtraction('<script>evil()</script>Real <b>text</b>')).toBe('Real text');
  });
});

describe('residual cases, fixed 31 Dec 2026', () => {
  const both = [cleanAndTruncateDescription, cleanDescriptionForExtraction];

  it('drops a lone low surrogate at the cut, in cleanAndTruncateDescription and cleanDescriptionForExtraction', () => {
    for (const clean of both) {
      for (let offset = 90; offset <= 102; offset++) {
        const out = clean('a'.repeat(offset) + '\uDE00' + 'b'.repeat(50), 100) as string;
        expect(LONE_SURROGATE.test(out), `half at ${offset}`).toBe(false);
        expect(out.length, `length at ${offset}`).toBeLessThanOrEqual(100);
      }
    }
  });

  it('drops half a pair from a body short enough to skip truncation, and keeps whole pairs', () => {
    for (const clean of both) {
      expect(clean('short \uDF0A body')).toBe('short  body');
      expect(clean('short \uD83C body')).toBe('short  body');
      expect(clean('\uD83C')).toBeNull();
      expect(clean(`aim ${TARGET}${TARGET} true`)).toBe(`aim ${TARGET}${TARGET} true`);
    }
  });

  it('never returns more than the cap, however small, and keeps the body rather than the marker', () => {
    for (const clean of both) {
      expect(clean('hello world', 0)).toBe('');
      expect(clean('hello world', -1)).toBe('');
      expect(clean('hello world', 1)).toBe('h');
      expect(clean('hello world', 2)).toBe('he');
      expect(clean('hello world', 3)).toBe('hel');
      expect(clean('hello world', 4)).toBe('h...');
      expect(clean(TARGET + 'hello', 1)).toBe('');
    }
  });
});
