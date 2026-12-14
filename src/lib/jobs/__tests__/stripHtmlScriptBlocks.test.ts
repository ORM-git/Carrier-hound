/**
 * stripHtml and cleanAndTruncateDescription must mean the same thing by "strip": a script or style block goes away
 * with its contents, not just its tags.
 *
 * Before this, stripHtml removed only the tags, so "<script>alert(1)</script>x" came back as "alert(1) x" while
 * cleanAndTruncateDescription returned "x". The function not named "strip" was the safer one, which is backwards.
 */
import { describe, expect, it } from 'vitest';
import { cleanAndTruncateDescription, stripHtml } from '../../../../scripts/utils/sanitizer';

describe('script and style blocks', () => {
  it('removes a script block together with its code', () => {
    expect(stripHtml('<script>alert(1)</script>x')).toBe('x');
    expect(cleanAndTruncateDescription('<script>alert(1)</script>x')).toBe('x');
  });

  it('removes a style block together with its rules', () => {
    expect(stripHtml('<style>.a{}</style>Body')).toBe('Body');
    expect(cleanAndTruncateDescription('<style>.a{}</style>Body')).toBe('Body');
  });

  it('removes a nested script block whole', () => {
    expect(stripHtml('<script>var a = 1; <script>inner()</script>')).toBe('');
    expect(cleanAndTruncateDescription('<script>var a = 1; <script>inner()</script>')).toBeNull();
  });

  it('removes a block with attributes and newlines inside', () => {
    const html = '<script type="text/javascript">\nvar a=1;\n</script>Visible';
    expect(stripHtml(html)).toBe('Visible');
    expect(cleanAndTruncateDescription(html)).toBe('Visible');
  });

  it('matches the tags case-insensitively and handles an empty block', () => {
    expect(stripHtml('<SCRIPT>evil()</SCRIPT>ok')).toBe('ok');
    expect(stripHtml('<script src="x.js"></script>kept')).toBe('kept');
    expect(stripHtml('<script></script>')).toBe('');
    expect(cleanAndTruncateDescription('<script></style></script>')).toBeNull();
  });

  it('keeps the text on both sides of a block', () => {
    expect(stripHtml('<p>Before</p><script>evil()</script><p>After</p>')).toBe('Before\n After');
    expect(stripHtml('<p>a</p><style>b{}</style><p>c</p>')).toBe('a\n c');
    expect(stripHtml('<div><script>a</script>b</div>')).toBe('b');
  });

  it('never lets script text reach a description', () => {
    expect(cleanAndTruncateDescription('<script>evil()</script>Real <b>text</b>')).toBe('Real text');
  });

  it('gives the same answer in both functions', () => {
    const corpus = [
      '<script>alert(1)</script>x',
      '<style>.a{}</style>Body',
      '<p>Before</p><script>evil()</script><p>After</p>',
      '<SCRIPT>evil()</SCRIPT>ok',
      'no blocks here',
      '<script src="x.js"></script>kept',
      '<script>unclosed alert(1)',
    ];
    for (const html of corpus) {
      expect(cleanAndTruncateDescription(html)).toBe(stripHtml(html) || null);
    }
  });

  it('leaves an unclosed block alone, in both functions', () => {
    // Pinned as it is: a block with no closing tag keeps its text. Dropping everything after a stray "<script"
    // would lose the rest of a real description, which is worse than the leak. Listed as a known residual case.
    expect(stripHtml('<script>unclosed alert(1)')).toBe('unclosed alert(1)');
    expect(cleanAndTruncateDescription('<script>unclosed alert(1)')).toBe('unclosed alert(1)');
    expect(stripHtml('<style>unclosed .a{}')).toBe('unclosed .a{}');
  });
});
