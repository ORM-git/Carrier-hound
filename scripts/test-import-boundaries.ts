/**
 * Import-boundary guard: only the /jobs route may import the detail view.
 *
 * Why this exists. JobDetailView.tsx is about 83KB of JSX. Every card in the
 * feed rendered next to it, so JobCardMenu used to import two string builders
 * from it and drag the whole module into the feed's chunk. #1934 moved those
 * builders to jobDetailLinks.ts. Nothing stopped the import coming back: the
 * existing detail suite reads the two files as text, so it cannot tell which
 * file a string lives in, and every component test stayed green when the old
 * import was restored.
 *
 * So this reads import statements, not text. It parses every module under
 * `src/` with the TypeScript compiler, resolves each specifier to a file on
 * disk, and fails if anything outside the allowlist resolves to the detail
 * module. It also pins the positive direction, so deleting the links import
 * instead of re-pointing it is caught too.
 *
 * Adding a legitimate importer means adding it to ALLOWED_IMPORTERS below, in
 * the same PR, where the reason is visible.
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

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx"];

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
 * A literal specifier, quoted or not. A dynamic import is often written with
 * backticks even when nothing is interpolated, so a plain StringLiteral check
 * would let `import(`@/components/jobs/JobDetailView`)` walk straight past.
 */
function literalText(node: ts.Node | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

/**
 * Every module specifier in the file that points at project code: static
 * imports, re-exports, dynamic import() and require().
 */
function moduleSpecifiersOf(file: string, source?: string): string[] {
  const text = source ?? fs.readFileSync(file, "utf8");
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const specifiers: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const literal = literalText(node.moduleSpecifier);
      if (literal !== null) specifiers.push(literal);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isDynamicImport || isRequire) {
        const literal = literalText(node.arguments[0]);
        if (literal !== null) specifiers.push(literal);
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
  for (const suffix of ["", ...EXTENSIONS]) {
    const candidate = base + suffix;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

/** Files that import the detail module, ignoring the allowlist. */
function detailImporters(files: Array<{ file: string; source?: string }>): string[] {
  const found: string[] = [];
  for (const { file, source } of files) {
    if (file === DETAIL_MODULE || ALLOWED_IMPORTERS.has(file)) continue;
    for (const specifier of moduleSpecifiersOf(file, source)) {
      if (resolveSpecifier(file, specifier) === DETAIL_MODULE) {
        found.push(`${path.relative(process.cwd(), file)} -> ${specifier}`);
        break;
      }
    }
  }
  return found;
}

function main() {
  console.log("Import boundary guard: only the /jobs route may import JobDetailView\n");

  if (!fs.existsSync(DETAIL_MODULE)) {
    fail(`detail module is missing at ${path.relative(process.cwd(), DETAIL_MODULE)}`);
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
    process.exit(1);
  }
  if (!fs.existsSync(LINKS_MODULE)) {
    fail(`link builders are missing at ${path.relative(process.cwd(), LINKS_MODULE)}`);
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
    process.exit(1);
  }

  const files = walk(SRC).map((file) => ({ file }));

  const violations = detailImporters(files);
  if (violations.length === 0) {
    pass(`no module outside the allowlist imports ${path.basename(DETAIL_MODULE)}`);
  } else {
    for (const violation of violations) {
      fail(`imports the detail module: ${violation}`);
    }
    console.error(
      "  The feed must not pull JobDetailView in. Import the builders from " +
        "components/jobs/jobDetailLinks instead, or add the importer to ALLOWED_IMPORTERS in this guard with a reason."
    );
  }

  const allowedImports = ALLOWED_IMPORTERS.size
    ? [...ALLOWED_IMPORTERS].map((file) => {
        const imports = moduleSpecifiersOf(file).some(
          (specifier) => resolveSpecifier(file, specifier) === DETAIL_MODULE
        );
        return { file: path.relative(process.cwd(), file), imports };
      })
    : [];
  for (const { file, imports } of allowedImports) {
    if (imports) {
      pass(`allowlisted importer still mounts the detail view: ${file}`);
    } else {
      fail(`allowlisted importer no longer imports the detail view: ${file}`);
    }
  }

  const menuSpecifiers = moduleSpecifiersOf(FEED_CARD_MENU);
  const menuUsesLinks = menuSpecifiers.some(
    (specifier) => resolveSpecifier(FEED_CARD_MENU, specifier) === LINKS_MODULE
  );
  if (menuUsesLinks) {
    pass("the feed card menu reads its builders from jobDetailLinks");
  } else {
    fail("the feed card menu no longer imports jobDetailLinks");
  }

  const linksSpecifiers = moduleSpecifiersOf(LINKS_MODULE);
  const linksPullsDetail = linksSpecifiers.some(
    (specifier) => resolveSpecifier(LINKS_MODULE, specifier) === DETAIL_MODULE
  );
  if (linksPullsDetail) {
    fail("jobDetailLinks imports the detail module, so the cycle is back");
  } else {
    pass("jobDetailLinks does not import the detail module");
  }

  // Negative control: the scanner must catch a real violation, so a clean tree
  // is evidence rather than an artefact of a scanner that finds nothing.
  const fixture = path.resolve(SRC, "components/jobs/__boundary_fixture__.tsx");
  const fixtureSource = [
    'import JobDetailView from "@/components/jobs/JobDetailView";',
    "export const Fixture = JobDetailView;",
  ].join("\n");
  const caught = detailImporters([{ file: fixture, source: fixtureSource }]);
  if (caught.length === 1) {
    pass("negative control: an import of the detail module is reported");
  } else {
    fail(`negative control: expected 1 violation, got ${caught.length}`);
  }

  const relativeFixture = path.resolve(SRC, "components/jobs/__boundary_fixture_relative__.tsx");
  const relativeSource = [
    'import JobDetailView from "./JobDetailView";',
    "export const Fixture = JobDetailView;",
  ].join("\n");
  const caughtRelative = detailImporters([{ file: relativeFixture, source: relativeSource }]);
  if (caughtRelative.length === 1) {
    pass("negative control: a relative import of the detail module is reported");
  } else {
    fail(`negative control: expected 1 relative violation, got ${caughtRelative.length}`);
  }

  // A dynamic import written with backticks and no interpolation is still a
  // static path. Checking only quoted strings let this walk past the guard.
  const templateFixture = path.resolve(SRC, "components/jobs/__boundary_fixture_template__.tsx");
  const templateSource = [
    "export const Fixture = import(`@/components/jobs/JobDetailView`);",
  ].join("\n");
  const caughtTemplate = detailImporters([{ file: templateFixture, source: templateSource }]);
  if (caughtTemplate.length === 1) {
    pass("negative control: a backtick dynamic import of the detail module is reported");
  } else {
    fail(`negative control: expected 1 backtick violation, got ${caughtTemplate.length}`);
  }

  const barrelFixture = path.resolve(SRC, "components/jobs/__boundary_fixture_barrel__.tsx");
  const barrelSource = [
    'export { default as JobDetailView } from "@/components/jobs/JobDetailView";',
  ].join("\n");
  const caughtBarrel = detailImporters([{ file: barrelFixture, source: barrelSource }]);
  if (caughtBarrel.length === 1) {
    pass("negative control: a re-export of the detail module is reported");
  } else {
    fail(`negative control: expected 1 barrel violation, got ${caughtBarrel.length}`);
  }

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main();
}
