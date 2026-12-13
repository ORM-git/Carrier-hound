/**
 * Every page that people land on needs exactly one main landmark. Some pages render it themselves; others are wrapped
 * by a shell that owns it (LoggedInAppShell renders <main id="main-content">). A per-file literal <main> requirement
 * called the wrapped pages broken, so this resolves the components a page renders and accepts a landmark that comes
 * from one of them, as long as that component is actually used in the page's markup.
 *
 * What counts as "rendered": a JSX tag for the imported binding, matched after comments and string literals are
 * stripped, so a commented-out tag or the text "<Shell" inside a string does not satisfy it.
 *
 * A quote is treated as a literal only from an expression position (= ( [ { , : ; ! & | ? + - * / % < >), because
 * JSX prose such as Don't or a URL like https://x is not a string. Two consequences, accepted rather than fixed:
 * a literal that follows a keyword such as return or case is read as code, which can only make this guard greener;
 * and a regex literal containing a quote, /['"]/, is read as a string start at that quote, which blanks the rest of
 * its line, so a landmark or shell tag later on that same line would be missed and that page reported red.
 *
 * Known limits of a source-text check like this one, left in on purpose:
 * - Conditional renders are not analysed. `<Shell />` inside a branch that never runs still counts.
 * - Dead code is not analysed. A tag in an unreachable block still counts.
 * - A component imported with dynamic() has no static import binding, so the import scan cannot see it. A page that
 *   gets its landmark from a dynamic() shell is reported as having no landmark even though it renders one.
 */
import fs from "fs";
import path from "path";

const TARGET_FILES = [
  "src/app/login/page.tsx",
  "src/app/signup/page.tsx",
  "src/app/radar/page.tsx",
  "src/app/privacy-policy/page.tsx",
  "src/app/terms-and-conditions/page.tsx",
];

/** Characters after which a quote starts a literal rather than JSX text. */
const EXPRESSION_PRECEDERS = new Set(["=", "(", "[", "{", ",", ":", ";", "!", "&", "|", "?", "+", "-", "*", "/", "%", "<", ">"]);

/** The last non-space character before an index, or "" at the start of the file. */
function precedingNonSpace(source: string, from: number): string {
  for (let i = from - 1; i >= 0; i--) {
    const c = source[i];
    if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") return c;
  }
  return "";
}

/**
 * Comments and string literals are never rendered, so a `<main>` or a `<Shell` inside one must not count. One pass,
 * so a `//` or `/*` inside a literal is not taken for a comment and a comment containing a quote is not taken for a
 * string. Quotes stop at a newline, which keeps an apostrophe in prose from swallowing the rest of a page. With
 * blankStrings off, literals are kept, which is what the import scan needs to read module specifiers.
 */
export function stripCommentsAndStrings(source: string, blankStrings = true): string {
  let out = "";
  let i = 0;
  const n = source.length;
  const blank = (seg: string) => (blankStrings ? seg.replace(/[^\n]/g, " ") : seg);
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    // A colon in front means a URL, not a comment: https://... inside JSX text is prose.
    if (c === "/" && next === "/" && precedingNonSpace(source, i) !== ":") {
      let j = i;
      while (j < n && source[j] !== "\n") j++;
      out += " ".repeat(j - i);
      i = j;
      continue;
    }
    // A quote opens a literal only from an expression position. JSX prose such as Don't or a quoted phrase
    // after a word is text, and treating it as a literal blanked the rest of the line, including a shell
    // rendered on it. Templates are always literals.
    if ((c === '"' || c === "'") && EXPRESSION_PRECEDERS.has(precedingNonSpace(source, i))) {
      const quote = c;
      let j = i + 1;
      while (j < n && source[j] !== quote && source[j] !== "\n") {
        if (source[j] === "\\") j++;
        j++;
      }
      if (source[j] === quote) j++;
      out += blank(source.slice(i, j));
      i = j;
      continue;
    }
    if (c === "`") {
      let j = i + 1;
      while (j < n && source[j] !== "`") {
        if (source[j] === "\\") j++;
        j++;
      }
      if (source[j] === "`") j++;
      out += blank(source.slice(i, j));
      i = j;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

const hasMainTag = (content: string) => /<main(\s+[^>]*|>)/.test(content) && /<\/main>/.test(content);

export interface LandmarkResult {
  file: string;
  hasMainOpening: boolean;
  hasMainClosing: boolean;
  /** Component the page renders that owns the landmark, when the page does not own one itself. */
  landmarkOwner?: string;
}

/** Imported bindings of a page, with the module specifier they came from. */
function importedBindings(content: string): Array<{ name: string; specifier: string }> {
  const out: Array<{ name: string; specifier: string }> = [];
  const importRe = /import\s+(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["']([^"']+)["']/g;
  for (const m of content.matchAll(importRe)) {
    const [, defaultName, named, specifier] = m;
    if (defaultName) out.push({ name: defaultName, specifier });
    if (named) {
      for (const part of named.split(",")) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name) out.push({ name, specifier });
      }
    }
  }
  return out;
}

function resolveSpecifier(specifier: string, root: string, fromFile: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) {
    base = path.join(root, "src", specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    // Relative specifiers resolve from the importing file's own directory, the way the bundler resolves them.
    // Resolving them from src/app reported "no landmark" for a page under src/app/radar importing ./components/x,
    // whose real target is src/app/radar/components/x.
    base = path.resolve(path.dirname(path.join(root, fromFile)), specifier);
  } else {
    return null;
  }
  // Extension order prefers .tsx over .ts, matching the bundler; keep it that way if you touch this list.
  for (const candidate of [base, `${base}.tsx`, `${base}.ts`, path.join(base, "index.tsx")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export function verifyMainLandmarks(
  fileContents: Record<string, string>,
  options: { root?: string; readFile?: (absPath: string) => string | null } = {}
): { passed: boolean; results: LandmarkResult[] } {
  const root = options.root ?? process.cwd();
  const readFile = options.readFile ?? ((p: string) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null));
  const results: LandmarkResult[] = [];
  let passed = true;

  for (const file of TARGET_FILES) {
    const content = fileContents[file] || "";
    const code = stripCommentsAndStrings(content);
    // Module specifiers are string literals, so the import scan reads the source with its strings kept.
    const imports = stripCommentsAndStrings(content, false);
    const own = hasMainTag(code);
    const result: LandmarkResult = {
      file,
      hasMainOpening: /<main(\s+[^>]*|>)/.test(code),
      hasMainClosing: /<\/main>/.test(code),
    };

    if (!own) {
      // The page may hand its landmark to a component it renders. Only a component that is actually used in the
      // page's JSX counts, and only if that component renders <main> itself.
      for (const { name, specifier } of importedBindings(imports)) {
        if (!new RegExp(`<${name}[\\s/>]`).test(code)) continue;
        const abs = resolveSpecifier(specifier, root, file);
        if (!abs) continue;
        const componentSource = readFile(abs);
        if (componentSource && hasMainTag(stripCommentsAndStrings(componentSource))) {
          result.landmarkOwner = path.relative(root, abs);
          break;
        }
      }
    }

    if (!own && !result.landmarkOwner) passed = false;
    results.push(result);
  }

  return { passed, results };
}

function main() {
  const isNegativeControl = process.argv.includes("--negative-control");
  console.log("==================================================================================");
  console.log("            TEST: MAIN LANDMARK PRESENCE ON AUTH, RADAR & LEGAL PAGES             ");
  if (isNegativeControl) {
    console.log("            MODE: NEGATIVE CONTROL (Simulating missing <main> tag in memory)      ");
  }
  console.log("==================================================================================\n");

  const fileContents: Record<string, string> = {};
  for (const relPath of TARGET_FILES) {
    fileContents[relPath] = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
  }

  if (isNegativeControl) {
    // Invert in memory: strip <main> tags from login page (it owns its landmark, and renders no shell that has one).
    fileContents["src/app/login/page.tsx"] = fileContents["src/app/login/page.tsx"]
      .replace(/<main/g, "<div")
      .replace(/<\/main>/g, "</div>");
  }

  const { passed, results } = verifyMainLandmarks(fileContents);

  for (const r of results) {
    const ok = (r.hasMainOpening && r.hasMainClosing) || Boolean(r.landmarkOwner);
    const where = r.hasMainOpening && r.hasMainClosing
      ? "own <main>"
      : r.landmarkOwner
      ? `landmark from ${r.landmarkOwner}`
      : "NO landmark";
    console.log(`[${ok ? "PASS" : "FAIL"}] ${r.file.padEnd(42)} -> ${where}`);
  }

  if (isNegativeControl) {
    if (!passed) {
      console.log("\n[NEGATIVE CONTROL] PASS-LOCAL: Missing <main> tag correctly caused test failure.");
      process.exit(1);
    } else {
      console.error("\n[NEGATIVE CONTROL] FAIL: Negative control did not trigger failure!");
      process.exit(0);
    }
  }

  if (!passed) {
    console.error("\nVERDICT: FAIL - One or more pages have no main landmark, neither their own nor from a rendered shell.");
    process.exit(1);
  }

  console.log("\nVERDICT: PASS-LOCAL (All 5 pages have a main landmark, their own or from the shell they render)");
  process.exit(0);
}

if (require.main === module) {
  main();
}
