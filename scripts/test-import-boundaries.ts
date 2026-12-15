/**
 * Import-boundary guard: only the /jobs route may import the detail view, and
 * every specifier in the feed must be statically resolvable.
 *
 * Why this exists. JobDetailView.tsx is about 83KB of JSX. Every feed card
 * renders next to it, so JobCardMenu used to import two string builders from it
 * and drag the whole module into the feed's chunk. #1934 moved those builders to
 * jobDetailLinks.ts. Nothing stopped the import coming back: the existing detail
 * suite reads the two files as text, so it cannot tell which file a string lives
 * in, and every component test stayed green when the old import was restored.
 *
 * So this reads import statements with the TypeScript compiler and resolves each
 * specifier to a file on disk. Two halves, and the second one is the point:
 *
 *  1. Enumeration. A specifier written as a quoted string, a backtick with no
 *     interpolation, a concatenation of constants or an interpolated template of
 *     constants is folded to its static path and checked. Re-exports count.
 *
 *  2. Fail-closed. In any file that is not allowed to reach the detail module, a
 *     specifier that cannot be folded to a static path at all is a violation, not
 *     a skip. A guard that only enumerates forms finds one more form each round;
 *     this one reports the unknown with a file and line instead, so the next form
 *     nobody thought of arrives as a failure with a name.
 *
 * Stated limit, deliberately not covered: a path held in a variable and passed to
 * require() or import(), as in `const p = "./JobDetailView"; require(p)`. Folding
 * that needs dataflow analysis, which is out of scope here. It is documented in
 * the PR body rather than left to be discovered.
 *
 * Adding a legitimate importer, or a legitimate non-static specifier, means adding
 * it to the list below in the same PR, where the reason is visible.
 */
import * as fs from "fs";
import * as path from "path";
import ts from "typescript";

const SRC = path.resolve(process.cwd(), "src");
const DETAIL_MODULE = path.resolve(SRC, "components/jobs/JobDetailView.tsx");
const LINKS_MODULE = path.resolve(SRC, "components/jobs/jobDetailLinks.ts");
const FEED_CARD_MENU = path.resolve(SRC, "components/jobs/JobCardMenu.tsx");

/** The route that mounts the detail view. It is supposed to import it. */
const ALLOWED_IMPORTERS = new Set<string>([path.resolve(SRC, "app/jobs/page.tsx")]);

/**
 * Files with a specifier that is only known at runtime. The radar globe is loaded
 * from a URL chosen at runtime, so the argument is a variable by design. These are
 * exempt from the fail-closed half only; the boundary half still applies to them.
 */
const RUNTIME_SPECIFIER_FILES = new Set<string>([
  path.resolve(SRC, "app/page.tsx"),
  path.resolve(SRC, "components/billing/ProLockScreen.tsx"),
]);

const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx"];

interface Specifier {
  /** The folded static path, or null when it cannot be folded. */
  text: string | null;
  line: number;
}

interface Source {
  file: string;
  source?: string;
}

let passed = 0;
let failed = 0;

function pass(message: string) {
  passed += 1;
  console.log(`  [PASS] ${message}`);
}

function fail(message: string) {
  failed += 1;
  console.error(`  [FAIL] ${message}`);
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      walk(full, out);
    } else if (entry.isFile() && /\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
      if (/\.(test|spec)\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) continue;
      out.push(full);
    }
  }
  return out;
}

/**
 * Fold an expression to the string it evaluates to, or null when that needs more
 * than constants: quoted strings, backticks with no interpolation, `+` of folded
 * operands, and templates whose every interpolation folds.
 */
function foldStatic(node: ts.Node | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isParenthesizedExpression(node)) {
    return foldStatic(node.expression);
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = foldStatic(node.left);
    if (left === null) return null;
    const right = foldStatic(node.right);
    return right === null ? null : left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      const value = foldStatic(span.expression);
      if (value === null) return null;
      text += value + span.literal.text;
    }
    return text;
  }
  return null;
}

/** Every module specifier in the file: static imports, re-exports, import(), require(). */
function moduleSpecifiersOf(file: string, source?: string): Specifier[] {
  const text = source ?? fs.readFileSync(file, "utf8");
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const specifiers: Specifier[] = [];
  const lineOf = (node: ts.Node) =>
    ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier;
      if (spec) specifiers.push({ text: foldStatic(spec), line: lineOf(spec) });
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      const first = node.arguments[0];
      if ((isDynamicImport || isRequire) && first) {
        specifiers.push({ text: foldStatic(first), line: lineOf(first) });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(ast);
  return specifiers;
}

/** Resolve a project-relative specifier to the file it actually loads. */
function resolveSpecifier(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) {
    base = path.resolve(SRC, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return null;
  }
  for (const suffix of EXTENSIONS) {
    const candidate = base + suffix;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function relative(file: string): string {
  return path.relative(process.cwd(), file);
}

/** Files whose imports reach the detail module, and files with unfoldable specifiers. */
function scan(sources: Source[]): { reachesDetail: string[]; unresolvable: string[] } {
  const reachesDetail: string[] = [];
  const unresolvable: string[] = [];
  for (const { file, source } of sources) {
    const exemptFromResolution = ALLOWED_IMPORTERS.has(file) || RUNTIME_SPECIFIER_FILES.has(file);
    for (const specifier of moduleSpecifiersOf(file, source)) {
      if (specifier.text === null) {
        if (!exemptFromResolution) {
          unresolvable.push(`${relative(file)}:${specifier.line}`);
        }
        continue;
      }
      if (file === DETAIL_MODULE) continue;
      if (resolveSpecifier(file, specifier.text) === DETAIL_MODULE) {
        reachesDetail.push(`${relative(file)}:${specifier.line} -> ${specifier.text}`);
      }
    }
  }
  return { reachesDetail, unresolvable };
}

function main() {
  console.log("Import boundary guard: only the /jobs route may import JobDetailView\n");

  for (const required of [DETAIL_MODULE, LINKS_MODULE]) {
    if (!fs.existsSync(required)) {
      fail(`required module is missing: ${relative(required)}`);
      console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
      process.exit(1);
    }
  }

  const files = walk(SRC).map((file) => ({ file }));
  const { reachesDetail, unresolvable } = scan(files);

  const outsideAllowlist = reachesDetail.filter((entry) => {
    const [location] = entry.split(" -> ");
    const file = path.resolve(process.cwd(), location.split(":")[0]);
    return !ALLOWED_IMPORTERS.has(file);
  });

  if (outsideAllowlist.length === 0) {
    pass(`no module outside the allowlist imports ${path.basename(DETAIL_MODULE)}`);
  } else {
    for (const violation of outsideAllowlist) {
      fail(`imports the detail module: ${violation}`);
    }
    console.error(
      "  The feed must not pull JobDetailView in. Import the builders from " +
        "components/jobs/jobDetailLinks instead, or add the importer to ALLOWED_IMPORTERS in this guard with a reason."
    );
  }

  if (unresolvable.length === 0) {
    pass("every specifier in src/ folds to a static path");
  } else {
    for (const violation of unresolvable) {
      fail(`specifier cannot be resolved statically: ${violation}`);
    }
    console.error(
      "  A specifier that cannot be folded could point at the detail module. Fold it to a literal, " +
        "or add the file to RUNTIME_SPECIFIER_FILES in this guard with a reason."
    );
  }

  for (const allowed of ALLOWED_IMPORTERS) {
    const imports = moduleSpecifiersOf(allowed).some(
      (specifier) => specifier.text !== null && resolveSpecifier(allowed, specifier.text) === DETAIL_MODULE
    );
    if (imports) {
      pass(`allowlisted importer still mounts the detail view: ${relative(allowed)}`);
    } else {
      fail(`allowlisted importer no longer imports the detail view: ${relative(allowed)}`);
    }
  }

  const menuUsesLinks = moduleSpecifiersOf(FEED_CARD_MENU).some(
    (specifier) =>
      specifier.text !== null && resolveSpecifier(FEED_CARD_MENU, specifier.text) === LINKS_MODULE
  );
  if (menuUsesLinks) {
    pass("the feed card menu reads its builders from jobDetailLinks");
  } else {
    fail("the feed card menu no longer imports jobDetailLinks");
  }

  const linksPullsDetail = moduleSpecifiersOf(LINKS_MODULE).some(
    (specifier) =>
      specifier.text !== null && resolveSpecifier(LINKS_MODULE, specifier.text) === DETAIL_MODULE
  );
  if (linksPullsDetail) {
    fail("jobDetailLinks imports the detail module, so the cycle is back");
  } else {
    pass("jobDetailLinks does not import the detail module");
  }

  // Negative controls: the scanner has to catch each form, so a clean tree is
  // evidence rather than an artefact of a scanner that finds nothing.
  const controls: Array<[string, string, "detail" | "unresolvable"]> = [
    ["a quoted static import", 'import D from "@/components/jobs/JobDetailView";', "detail"],
    ["a relative import", 'import D from "./JobDetailView";', "detail"],
    ["a backtick dynamic import", "export const P = import(`@/components/jobs/JobDetailView`);", "detail"],
    [
      "a concatenation of string constants",
      'export const P = import("./JobDetail" + "View");',
      "detail",
    ],
    [
      "an interpolated template of constants",
      "export const P = import(`./Job${'DetailView'}`);",
      "detail",
    ],
    [
      "a re-export through a barrel",
      'export { default as JobDetailView } from "@/components/jobs/JobDetailView";',
      "detail",
    ],
    ["a specifier that needs dataflow", "const p = './JobDetailView'; export const P = require(p);", "unresolvable"],
  ];

  for (const [label, fixtureSource, expected] of controls) {
    const fixture = path.resolve(SRC, "components/jobs/__boundary_fixture__.tsx");
    const result = scan([{ file: fixture, source: fixtureSource }]);
    const caught = expected === "detail" ? result.reachesDetail : result.unresolvable;
    if (caught.length === 1) {
      pass(`negative control: ${label} is reported`);
    } else {
      fail(`negative control: ${label} was not reported (${caught.length} violations)`);
    }
  }

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main();
}
