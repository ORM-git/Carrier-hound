/**
 * src/lib/replay/replayMaskScan.ts
 *
 * Finds JSX in a file that renders a personal value outside every replay-masking mechanism.
 *
 * Why this exists (17 Dec, keeper's finding on #2672): LoggedInAppShell masks its whole <main> by default
 * (`data-ph-mask`), so any page under the shell is covered. /jobs never mounts the shell - it renders AppTopBar
 * directly - so the busiest signed-in page in the product is protected only by hand-kept markers on the elements that
 * render resume, profile or contact text. A panel added to /jobs tomorrow that quotes a resume is exposed the day it
 * ships, and replays are kept 30 days and cannot be recalled.
 *
 * The check is syntactic on purpose: it parses the file with the TypeScript parser (already a devDependency, already
 * used by several tests here) and looks at two things, never at types -
 *   1. does a JSX expression render a personal field by name, and
 *   2. is that expression inside an element that carries `data-ph-mask`.
 *
 * What it cannot see, stated rather than implied: a value that is personal only by provenance. If a parent builds a
 * string and passes it down as `text`, the child renders `{text}` and this scan sees nothing personal there; the parent
 * is caught instead, because the scan runs over every file in the tree rather than a list of known components. A value
 * that is personal with no personal identifier anywhere in the file is invisible to it.
 */

import ts from "typescript";

/**
 * Field names that carry personal text, as a bare name anywhere in the expression.
 *
 * Deliberately specific rather than a bare `name` or `text`: a guard that fires on every `name` is a guard someone
 * switches off in a week. `userInitial` is here because the /radar avatar renders a capital letter derived from the
 * email, which no other entry catches.
 */
export const BARE_PERSONAL_FIELD =
  /(?:^|[^A-Za-z0-9_$])(?:email|phone|phoneNumber|firstName|lastName|fullName|displayName|userName|userInitial|user_metadata|userMetadata|resumeText|resumeFileName|resumeProfile|coverLetter|coverLetterText|linkedin|portfolio|streetAddress|postalAddress)(?:[^A-Za-z0-9_$]|$)/;

/**
 * The same idea one step out: a personal field reached through an object that says what it is.
 *
 * `headline` is here only as `candidate.headline`, never as a bare word, because a company or job headline is not a
 * person - a vocabulary entry that manufactures escapes is how a guard gets switched off.
 */
export const QUALIFIED_PERSONAL_FIELD =
  /(?:^|[^A-Za-z0-9_$])(?:candidate|profile|applicant|resume)\.(?:name|email|phone|summary|headline|text)(?:[^A-Za-z0-9_$]|$)/;

/** Whether this expression text renders a personal value. */
export function rendersPersonalValue(text: string): boolean {
  return BARE_PERSONAL_FIELD.test(text) || QUALIFIED_PERSONAL_FIELD.test(text);
}

/** The attribute that masks an element's text in replays. */
export const MASK_ATTRIBUTE = "data-ph-mask";

/** A line-level escape hatch, which must carry a reason: `replay-safe: this is a job title, not a person`. */
export const ESCAPE_DIRECTIVE = /replay-safe:[ \t]*(.*?)[ \t]*(?:\*\/\}|-->)?$/;

/**
 * Attributes that carry no page text: a DOM id, an ARIA relation, a class, a key, a form value (inputs are masked by
 * the recorder's own input rule), an href. Rendering a value into one of these is not a replay leak of page text, and
 * flagging them buries the hits that are.
 */
const STRUCTURAL_ATTRIBUTE =
  /^(?:id|key|className|style|value|defaultValue|href|src|aria-[a-z-]+|htmlFor|name|type|role|tabIndex|data-[a-z-]+)$/;

export interface Violation {
  file: string;
  line: number;
  text: string;
  reason: "unmasked" | "escape-without-reason";
}

/** Whether any element is rendered inside this expression. */
function containsJsx(node: ts.Node): boolean {
  let found = false;
  const look = (child: ts.Node) => {
    if (found) return;
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child)) {
      found = true;
      return;
    }
    ts.forEachChild(child, look);
  };
  ts.forEachChild(node, look);
  return found;
}

/**
 * Whether the expression is the thing that renders a value, rather than a container around elements that do.
 *
 * Judged: a property read, a bare identifier, an index, a template, a call, a concatenation, a conditional. Those are
 * the shapes that put a value on screen, and `email.charAt(0).toUpperCase()` and `first + " " + last` are names a
 * reader would see.
 *
 * Not judged: anything whose subtree holds JSX. `<div>{user ? <span>{profile.email}</span> : null}</div>` is a
 * container; the leaf inside it is judged on its own, and flagging the container as well reports every conditional in
 * the codebase and buries the hits that matter.
 */
function isRenderedValue(expr: ts.Expression): boolean {
  if (containsJsx(expr)) return false;
  if (ts.isPropertyAccessExpression(expr)) return true;
  if (ts.isIdentifier(expr)) return true;
  if (ts.isElementAccessExpression(expr)) return true;
  if (ts.isTemplateExpression(expr)) return true;
  if (ts.isCallExpression(expr)) return true;
  if (ts.isBinaryExpression(expr)) return true;
  if (ts.isConditionalExpression(expr)) return true;
  if (ts.isParenthesizedExpression(expr)) return true;
  return false;
}

/** Whether the element carries `data-ph-mask` in a form that masks (bare, empty string, or a literal `true`). */
function carriesMask(node: ts.JsxElement | ts.JsxSelfClosingElement): boolean {
  const attrs = ts.isJsxElement(node) ? node.openingElement.attributes : node.attributes;
  for (const attr of attrs.properties) {
    if (!ts.isJsxAttribute(attr)) continue;
    if (attr.name.getText() !== MASK_ATTRIBUTE) continue;
    if (!attr.initializer) return true;
    const text = attr.initializer.getText();
    return text === '""' || text === "''" || text === "{true}";
  }
  return false;
}

/**
 * The escape hatch for the line the expression sits on, or the line above it.
 *
 * A directive with no reason is NOT an escape: the failure mode of every guard of this shape is that the first
 * legitimate block becomes an ignore list, so the hatch has to be written in the diff with a reason beside it.
 */
function escapeOnLine(lines: string[], line: number): "none" | "reasoned" | "bare" {
  for (const idx of [line - 1, line - 2]) {
    const text = lines[idx];
    if (text === undefined) continue;
    const match = ESCAPE_DIRECTIVE.exec(text);
    if (!match) continue;
    return (match[1] ?? "").trim().length >= 8 ? "reasoned" : "bare";
  }
  return "none";
}

/** Scan one file's source for personal text rendered outside a mask. */
export function scanFileForUnmaskedPersonalText(fileName: string, source: string): Violation[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = source.split(/\r?\n/);
  const violations: Violation[] = [];

  const visit = (node: ts.Node, masked: boolean) => {
    let nowMasked = masked;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (carriesMask(node)) nowMasked = true;
    }
    if (ts.isJsxExpression(node) && node.expression && !nowMasked && isRenderedValue(node.expression)) {
      const attr = ts.isJsxAttribute(node.parent) ? node.parent : null;
      if (attr && STRUCTURAL_ATTRIBUTE.test(attr.name.getText())) {
        ts.forEachChild(node, (child) => visit(child, nowMasked));
        return;
      }
      const text = node.expression.getText(sf);
      if (rendersPersonalValue(text)) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        const escape = escapeOnLine(lines, line);
        if (escape === "none") {
          violations.push({ file: fileName, line, text: text.slice(0, 120), reason: "unmasked" });
        } else if (escape === "bare") {
          violations.push({ file: fileName, line, text: text.slice(0, 120), reason: "escape-without-reason" });
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, nowMasked));
  };
  visit(sf, false);
  return violations;
}
