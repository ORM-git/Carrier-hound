import { describe, expect, it } from "vitest";
import { stripComments } from "@/lib/testing/sourceText";

/**
 * A guard that greps source for a forbidden shape is reading code, not prose.
 *
 * `signupEntryDestinations` produced this helper: its comment named the signup path and the guard reddened on it, and
 * the only way out of that red was to reword the comment. That is the failure worth pinning - not the false red itself,
 * but that a false red teaches the next person to write around the tool instead of fixing it.
 *
 * The rule the guards apply is `/\/signup(?=["'`])/` - a signup path followed by a quote, i.e. a link. These cells hold
 * that rule against a stripped comment and against stripped code, so the helper is proved to make the distinction the
 * guard needs rather than merely to run.
 */
const BARE_SIGNUP = /\/signup(?=["'`])/;

describe("a source guard reads code, not comments", () => {
  it("blanks a line comment that names the path, so prose is not a violation", () => {
    const prose = `// the signup page's button reads "Sign up with Google"; /signup's label is different`;
    expect(BARE_SIGNUP.test(prose)).toBe(true);
    expect(BARE_SIGNUP.test(stripComments(prose))).toBe(false);
  });

  it("keeps the same shape in code, so a real link is still a violation", () => {
    const code = `const href = "/signup";`;
    expect(BARE_SIGNUP.test(stripComments(code))).toBe(true);
  });

  it("blanks a block comment and keeps every line number", () => {
    const text = ["const a = 1;", "/*", "  /signup' in a block comment", "*/", "const b = 2;", "const c = '/signup';"].join("\n");
    const stripped = stripComments(text);
    expect(stripped.split("\n")).toHaveLength(text.split("\n").length);
    expect(stripped.split("\n")[2].trim()).toBe("");
    expect(BARE_SIGNUP.test(stripped.split("\n")[5])).toBe(true);
  });

  it("leaves a URL in JSX text alone: a slash after a colon is not a comment", () => {
    const jsx = `<a href="https://careermonke.com/signup">x</a>`;
    expect(stripComments(jsx)).toBe(jsx);
  });

  it("does not parse strings, and says so: a quoted // IS blanked", () => {
    // The limitation, pinned rather than discovered. A guard whose forbidden shape can appear inside a string literal
    // after a `//` needs a real parser, not this helper; the guards that use it look for paths and identifiers that
    // appear as code or as plain quoted values, and none of them looks for `//` inside a string.
    expect(stripComments(`const s = "// /signup";`)).not.toContain("/signup");
  });
});
