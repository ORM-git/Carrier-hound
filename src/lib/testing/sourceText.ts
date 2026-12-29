/**
 * Source text a guard may scan: code, with the comments blanked out.
 *
 * A guard that greps source for a forbidden shape is reading *code*, but `readFileSync(...).includes(...)` cannot tell
 * code from prose. The failure is not a false red on its own - it is what a false red teaches: the first move after one
 * is to reword your own comment to please the tool, and the next reader never learns why the words are arranged that
 * way. `signupEntryDestinations` produced this file: its comment named the signup path and the guard reddened on prose.
 *
 * Blanking rather than deleting keeps every line number, so a violation still reports the line it is on. A `//` that
 * follows a colon is left alone, because that is a URL in JSX text (`https://...`), not a comment.
 */
const TOKENS = new RegExp(
  [
    String.raw`(?<!:)\/\/[^\n]*`, // not after a colon: that is a URL in JSX text
    String.raw`\/\*[\s\S]*?\*\/`,
  ].join("|"),
  "g",
);

/** Blanks each comment with spaces and keeps every newline, so a reported line is still the real line. */
export function stripComments(text: string): string {
  return text.replace(TOKENS, (token) => (/^\/[/*]/.test(token) ? token.replace(/[^\n]/g, " ") : token));
}
