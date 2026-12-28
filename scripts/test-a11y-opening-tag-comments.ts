/**
 * scripts/test-a11y-opening-tag-comments.ts
 *
 * A comment inside a JSX opening tag must not end the scan.
 *
 * Why this exists (27 Dec 2026): scripts/audit-static-a11y.ts reported
 * [BUTTON-NO-NAME] src/app/start/page.tsx:406 on a button that has its visible name, "View demo". The cause was the
 * scanner, not the button: readOpeningTag tracked quotes across the opening tag but knew nothing about comments, so the
 * apostrophe in a comment inside the onClick expression - "the demo's ordinary ending" - opened a string that never
 * closed. The scan ran past the tag's own ">", the body it then read started after the element, and the name check
 * found no text. The tempting fix is to reword the comment; that leaves the auditor broken and teaches everyone to
 * avoid contractions inside JSX attribute expressions, and the next person gets a failure pointing at a button that is
 * perfectly labelled.
 *
 * So this cell pins the scanner: an opening tag whose attribute expression contains a comment with an apostrophe is
 * found, ends at its own ">", and its name is read. It also pins that the name check itself is not weakened - a button
 * with no text and no label still fails.
 *
 * Run: npx tsx scripts/test-a11y-opening-tag-comments.ts
 */
import assert from "node:assert";
import { buttonHasAccessibleName, readOpeningTag } from "./audit-static-a11y";

const buttonAt = (lines: string[]) => {
  const idx = lines.findIndex((line) => /<button(?=[\s>]|$)/.test(line));
  assert.notStrictEqual(idx, -1, "the fixture must contain a button");
  return { lines, idx, col: lines[idx].indexOf("<button") };
};

const nameOf = (lines: string[]) => {
  const { idx, col } = buttonAt(lines);
  return buttonHasAccessibleName(lines, idx, col);
};

// 1. A line comment carrying an apostrophe, inside the onClick expression.
const lineComment = [
  '          <button',
  '            type="button"',
  '            data-testid="start-demo"',
  '            onClick={() => {',
  "              // the demo's ordinary ending",
  '              router.push("/demo");',
  '            }}',
  '          >',
  '            View demo',
  '          </button>',
];
// The name first: it is the property the auditor reports, and it is what the live failure was.
assert.strictEqual(nameOf(lineComment).hasName, true, "a comment's apostrophe must not hide the tag's end");
const lineTag = readOpeningTag(lineComment, 0, lineComment[0].indexOf("<button"));
assert.ok(lineTag.tag.includes('data-testid="start-demo"'), "the tag is read through to its own attributes");
assert.strictEqual(lineTag.endLine, 7, "the opening tag ends on the line carrying its own '>'");

// 2. The same, as a block comment.
const blockComment = [
  '        <button',
  '          type="button"',
  '          onClick={() => {',
  "            /* the demo's ordinary ending */",
  '            go();',
  '          }}',
  '        >',
  '          View demo',
  '        </button>',
];
assert.strictEqual(nameOf(blockComment).hasName, true, "a block comment's apostrophe must not hide the tag's end");

// 3. The name check still bites. Same shape, no visible text and no label.
const unnamed = [
  '        <button',
  '          type="button"',
  '          onClick={() => {',
  "            // the demo's ordinary ending",
  '            go();',
  '          }}',
  '        >',
  '          <svg viewBox="0 0 24 24" />',
  '        </button>',
];
assert.strictEqual(nameOf(unnamed).hasName, false, "a button with no text and no label must still fail");

// 4. A "//" inside a quoted string is a string, not a comment: the string's own quote still opens and closes normally.
const stringWithSlashes = [
  '        <button',
  '          type="button"',
  '          onClick={() => go("https://example.test/demo")}',
  '        >',
  '          View demo',
  '        </button>',
];
assert.strictEqual(nameOf(stringWithSlashes).hasName, true, "a URL in a string is not a comment");

console.log("a11y opening-tag comments test: all passed");
