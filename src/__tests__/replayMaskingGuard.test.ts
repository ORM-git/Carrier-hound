// 18 Dec: session replays are kept 30 days and cannot be recalled or redacted, so an unmasked personal string is a
// permanent disclosure. Every surface but /jobs is protected by a mechanism - the app shell masks its whole main by
// default - and /jobs renders its top bar directly, so protection there rests on markers someone remembers to add.
// This guard is what stops the next panel from being the one nobody remembered.
//
// How it decides "renders a personal value": each .tsx is compiled with esbuild (JSX -> jsx() calls, no type
// information needed) and the guard reads the `children` values out of the compiled output. That is the difference
// between a string on the page and a string on its way somewhere: `JSON.stringify({ email })` and `value={email}` are
// not children, and `{user.email}` inside a <p> is. A component that renders one must be under the shell, inside a
// blocked layout, or carry a replay marker.
//
// Known limit, stated rather than papered over: this is a component-level guard. A file with one marked element and a
// second unmarked one passes, and a value derived into a variable before rendering is caught by the file-level rule
// only when the same file also reads the identifier. It catches the case it exists for - a new component that renders
// personal data with no mechanism at all - and it does not claim to catch more.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { transformSync } from "esbuild";

const ROOT = resolve(__dirname, "../..");
const SRC = join(ROOT, "src");

const MARKERS = ["data-ph-mask", "data-ph-block"];
const SHELL_IMPORT = "LoggedInAppShell";

/** Personal identifiers. Narrow on purpose: `name` alone is every field in the app. */
const PERSONAL =
  /\b(user\??\.email|user_metadata|firstName|lastName|fullName|resumeText|resume\??\.text|candidate\??\.(name|email|phone|summary|headline)|profile\??\.(email|name|summary)|phone|email|userInitial)\b/;

/** Files that render no DOM, or whose mechanism this file cannot see. An entry without a reason is a bug in the list. */
const ALLOWED: Record<string, string> = {
  "src/components/analytics/PostHogProvider.tsx":
    "identify() only: reads session.user.email to key analytics, renders nothing",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__" || entry === "node_modules") continue;
      walk(full, out);
    } else if (entry.endsWith(".tsx") && !entry.includes(".test.")) {
      out.push(full);
    }
  }
  return out;
}

/** A route layout that blocks the whole subtree is a mechanism for every page under it. */
function blockedByLayout(file: string): boolean {
  // The admin panel renders other people's accounts and src/app/admin/layout.tsx blocks the whole subtree. Its
  // components live under src/components/admin, outside src/app, so the directory stands in for the layout it is only
  // ever mounted under - stated here because that is an assumption, not something this file can check.
  if (relative(ROOT, file).startsWith("src/components/admin/")) return true;
  let dir = dirname(file);
  while (dir.startsWith(join(ROOT, "src", "app"))) {
    try {
      if (MARKERS.some((m) => readFileSync(join(dir, "layout.tsx"), "utf8").includes(m))) return true;
    } catch {
      // no layout at this level
    }
    if (dir === join(ROOT, "src", "app")) break;
    dir = dirname(dir);
  }
  return false;
}

/** The `children` expressions in the compiled output - the strings that actually reach the DOM. */
export function renderedExpressions(source: string): string[] {
  const compiled = transformSync(source, { loader: "tsx", jsx: "automatic", format: "esm" }).code;
  const found: string[] = [];
  const re = /children:\s*([^,}]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(compiled))) found.push(match[1]);
  return found;
}

/** Exported so the test can prove it bites on a source it does not have to ship. */
export function findViolations(file: string, source: string): string[] {
  const rel = relative(ROOT, file);
  if (ALLOWED[rel]) return [];
  if (blockedByLayout(file)) return [];
  if (MARKERS.some((m) => source.includes(m))) return [];
  if (source.includes(SHELL_IMPORT)) return [];

  // A quoted child is static text that happens to contain the word ("By email:", "Enter your email below to sign in").
  // Only an expression can be a reader's own value.
  const rendered = renderedExpressions(source)
    .filter((expr) => !/^["'`]/.test(expr.trim()))
    .filter((expr) => PERSONAL.test(expr));
  if (rendered.length === 0) return [];
  return [
    `${rel}: renders a personal value (${rendered[0].trim()}) but is neither under the shell nor marked - add ${MARKERS[0]} to the element that renders it, or put the component under LoggedInAppShell`,
  ];
}

describe("session-replay masking guard", () => {
  it("every .tsx that renders a personal value is under the shell, in a blocked layout, or marked", () => {
    const files = walk(SRC);
    expect(files.length, "the walk must actually find source files").toBeGreaterThan(100);
    const violations = files.flatMap((file) => findViolations(file, readFileSync(file, "utf8")));
    expect(violations, `unmasked personal data:\n${violations.join("\n")}`).toEqual([]);
  });

  it("bites: a component that renders a name outside every mechanism is a violation", () => {
    const violating = `
      export default function ContactPanel({ user }: { user: { email: string } }) {
        return <div className="card"><p>{user.email}</p></div>;
      }
    `;
    const found = findViolations(join(ROOT, "src/components/ContactPanel.tsx"), violating);
    expect(found.length, "the guard must flag a component that renders an email with no mechanism").toBeGreaterThan(0);
    expect(found[0]).toContain("ContactPanel.tsx");
  });

  it("does not flag a string on its way somewhere rather than on the page", () => {
    const notRendered = `
      export default function ContactForm({ email }: { email: string }) {
        return <form><input value={email} /></form>;
      }
      export const body = () => JSON.stringify({ email });
    `;
    expect(findViolations(join(ROOT, "src/components/ContactForm.tsx"), notRendered)).toEqual([]);
  });

  it("passes a component that marks the element that renders it", () => {
    const compliant = `
      export default function ContactPanel({ user }: { user: { email: string } }) {
        return <div className="card"><p data-ph-mask="">{user.email}</p></div>;
      }
    `;
    expect(findViolations(join(ROOT, "src/components/ContactPanel.tsx"), compliant)).toEqual([]);
  });
});
